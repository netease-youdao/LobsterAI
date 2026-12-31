import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { shallowEqual, useDispatch, useSelector } from 'react-redux';

import { AgentUiEvent } from '../shared/agent/constants';
import { ExpertUiEvent } from '../shared/agent/presets';
import { AppIpcChannel, type OpenSettingsRequest, OpenSettingsTab } from '../shared/app/constants';
import {
  APP_UPDATE_HEARTBEAT_INTERVAL_MS,
  APP_UPDATE_POLL_INTERVAL_MS,
  type AppUpdateInfo,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
  isManualDownloadUrl,
} from '../shared/appUpdate/constants';
import { AuthAccessPolicy } from '../shared/auth/constants';
import { BrowserPasskeyUiEvent } from '../shared/browserWebAccess/passkeys';
import { OPEN_CUA_SETTINGS } from '../shared/computerUse/constants';
import { getPersistedCoworkSessionId } from '../shared/cowork/constants';
import { OpenClawQuestion } from '../shared/cowork/openclawQuestion';
import { DesktopCompanionMainPage } from '../shared/desktopCompanion/constants';
import { ENABLE_EXPERT_PLAZA_UI, ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../shared/featureFlags';
import { FeedbackUiEvent } from '../shared/feedback/constants';
import { ImageCreation } from '../shared/imageCreation/constants';
import {
  LibraryNavigationEvent,
  LibrarySourceFilter,
} from '../shared/library/constants';
import type { LibrarySessionRef } from '../shared/library/types';
import { isCliConnectorId } from '../shared/mcp/cliConnector';
import { NetworkStatus } from '../shared/network/constants';
import {
  buildThinkingConfigFromLevelMap,
  type ModelThinkingConfig,
  type ModelThinkingLevelMap,
  ProviderName,
  ProviderRegistry,
  sanitizeModelThinkingLevelMap,
} from '../shared/providers';
import { CoreSkillId } from '../shared/skills/constants';
import {
  DEFAULT_SIDEBAR_TASK_FILTER,
  DelegatedVisibilityKey,
  ScheduledVisibilityKey,
  type SidebarTaskFilter,
} from './components/agentSidebar/taskFilter';
import { CoworkView } from './components/cowork';
import {
  CoworkShortcutDirection,
  type CoworkTaskSearchRequestEventDetail,
  CoworkTaskSearchRequestSource,
  CoworkUiEvent,
} from './components/cowork/constants';
import {
  ConversationSearchShortcutTarget,
  resolveConversationSearchShortcutTarget,
} from './components/cowork/conversationSearchShortcut';
import CoworkNativeQuestionModal from './components/cowork/CoworkNativeQuestionModal';
import CoworkPermissionModal from './components/cowork/CoworkPermissionModal';
import CoworkQuestionWizard from './components/cowork/CoworkQuestionWizard';
import { DailyCheckInCelebrationHost } from './components/DailyCheckInCelebration';
import { DshEmbeddedPluginView } from './components/dsh/DshEmbeddedPluginView';
import EngineSoftNoticeBar from './components/dsh/EngineSoftNoticeBar';
import { getDshPluginPanelKey, pluginOwnsPanel } from './components/dsh/pluginViewModel';
import { appendPluginDraft } from './components/dsh/workbenchInteractions';
import { useWorkbenchAccess } from './components/dsh/workbenchPreference';
import ExpertPlazaView from './components/experts/ExpertPlazaView';
import FeedbackDialog from './components/feedback/FeedbackDialog';
import LaunchAdModal from './components/LaunchAdModal';
import LibraryView from './components/library/LibraryView';
import FirstRunLoginIntroduction from './components/login/FirstRunLoginIntroduction';
import { MigrationReportModal } from './components/migration/MigrationReportModal';
import LegacyHistorySyncModal from './components/ownership/LegacyHistorySyncModal';
import OwnershipHost from './components/ownership/OwnershipHost';
import { ScheduledTasksView } from './components/scheduledTasks';
import { OpenRunConversation } from './components/scheduledTasks/RunFollowUp';
import type { SettingsOpenOptions } from './components/Settings';
import { SettingsTabId, settingsTabTarget } from './components/settings/settingsTabs';
import Sidebar from './components/Sidebar';
import { SkillsAndConnectorsView, SkillsConnectorsSection } from './components/skillsAndConnectors';
import SkinBackdrop, { SkinBackdropVariant } from './components/skin/SkinBackdrop';
import SkinPresentationScope from './components/skin/SkinPresentationScope';
import StartupCreditCampaign from './components/StartupCreditCampaign';
import {
  APP_SHOW_TOAST_EVENT,
  type ToastEventDetail,
  ToastStack,
  ToastTone,
} from './components/Toast';
import AppUpdateBadge from './components/update/AppUpdateBadge';
import AppUpdateBlockingPanel from './components/update/AppUpdateBlockingPanel';
import AppUpdateCard from './components/update/AppUpdateCard';
import { formatAppUpdateError } from './components/update/appUpdateErrorText';
import AppUpdateInstallConfirmDialog from './components/update/AppUpdateInstallConfirmDialog';
import AppUpdateInteractionOverlay from './components/update/AppUpdateInteractionOverlay';
import {
  isAppUpdateInteractionBlockingStatus,
  shouldBlockAppInteractionForUpdate,
} from './components/update/appUpdateInteractionState';
import AppUpdateModal from './components/update/AppUpdateModal';
import { shouldShowAppUpdateNotice } from './components/update/appUpdateNoticeState';
import { resolveWhatsNewInfo } from './components/update/appUpdateStageModel';
import AppUpdateWhatsNewDialog from './components/update/AppUpdateWhatsNewDialog';
import { useToastQueue } from './components/useToastQueue';
import WindowsAppTitleBar from './components/window/WindowsAppTitleBar';
import {
  defaultConfig,
  extractProviderHost,
  getProviderDisplayName,
  isUnnamedCustomProvider,
  ShortcutAction,
} from './config';
import { clientVisibility } from './features/enterpriseAccount/clientFeatures';
import { selectIsEnterpriseAccount } from './features/enterpriseAccount/selectors';
import { useTeamSkillSync } from './features/enterpriseAccount/useTeamSkillSync';
import { SkinProvider } from './providers/SkinProvider';
import { agentService } from './services/agent';
import { apiService } from './services/api';
import { applyAppConfigToStore } from './services/appConfigModels';
import { AppDeepLinkEvent, type AppDeepLinkTarget, RemoteControlDeepLink } from './services/appDeepLink';
import { authService } from './services/auth';
import {
  RendererAuthGateMode,
  resolveRendererAuthGateState,
} from './services/authGate';
import { configService } from './services/config';
import { coworkService } from './services/cowork';
import { cancelPendingCoworkDeepLink, executeCoworkDeepLink } from './services/coworkDeepLink';
import {
  DSH_OPEN_EMBEDDED_PLUGIN_EVENT,
  DSH_PLUGINS_CHANGED_EVENT,
  type DshEmbeddedPluginTarget,
  dshHostService,
  type DshPluginsChangedDetail,
  mapDshPluginModelsToStoreModels,
} from './services/dshHost';
import { warmupSessionExtensions } from './services/dshSessionExtensions';
import { openExpertDraft } from './services/expertOnboarding';
import { i18nService } from './services/i18n';
import type { PreparedImageExampleReference } from './services/imageCreationDraft';
import {
  beginLatestAsyncRequest,
  invalidateLatestAsyncRequest,
  isLatestAsyncRequest,
} from './services/latestAsyncRequest';
import { LogReporterAction, reportYdAnalyzer } from './services/logReporter';
import { installOfficeAgentBridges } from './services/office/officeFormats';
import { reportOnboardingAction } from './services/onboardingAnalytics';
import { resolveOpenWithAttachments } from './services/openWith';
import { ownershipService } from './services/ownership';
import { LegacyBatchModalMode, ownershipBatchService, resolveDefaultBatchScope } from './services/ownershipBatch';
import { remoteSettingsService } from './services/remoteSettings';
import { scheduledTaskService } from './services/scheduledTask';
import { getMouseButtonHistoryDirection, sessionNavigationService } from './services/sessionNavigation';
import { isTextEditingSafeShortcut, matchesShortcut } from './services/shortcuts';
import { themeService } from './services/theme';
import { watchWecomRecovery } from './services/wecomRecovery';
import { RootState, store } from './store';
import {
  selectCurrentSessionId,
  selectFirstCurrentSessionPendingPermission,
  selectHasRunningCoworkSessions,
  selectPendingPermissions,
} from './store/selectors/coworkSelectors';
import { openArtifactPreviewTab } from './store/slices/artifactSlice';
import { setAuthAccessState } from './store/slices/authSlice';
import {
  addDraftAttachment,
  clearDraftAttachments,
  clearDraftSelectedTextSnippets,
  setDraftAttachments,
  setDraftCollaborationMode,
  setDraftKitIds,
  setDraftPrompt,
  setDraftSkillIds,
} from './store/slices/coworkSlice';
import { setActiveKitIds } from './store/slices/kitSlice';
import { setAvailableModels, setDshPluginModels } from './store/slices/modelSlice';
import { clearSelection } from './store/slices/quickActionSlice';
import { setActiveSkillIds } from './store/slices/skillSlice';
import type { Agent } from './types/agent';
import { CoworkCollaborationMode, type CoworkPermissionResult } from './types/cowork';
import { MainView } from './types/navigation';

// The settings tree includes the plugin catalog, provider setup and permission
// management. Neither a restored transcript nor the composer needs it at boot.
const SettingsDialog = React.lazy(() => import('./components/Settings'));

function Settings(props: React.ComponentProps<typeof SettingsDialog>) {
  return (
    <React.Suspense fallback={(
      <div className="fixed inset-0 z-50 grid cursor-progress place-items-center" role="status" aria-label={i18nService.t('loading')}>
        <span className="size-6 animate-spin rounded-full border-2 border-muted border-t-action" />
      </div>
    )}>
      <SettingsDialog {...props} />
    </React.Suspense>
  );
}

// Only the explicit WebUI fallback needs the transcript takeover and dock observers.
const WorkbenchPreview = React.lazy(() => import('./components/dsh/WorkbenchPreview')
  .then(module => ({ default: module.WorkbenchPreview })));

const AGENT_TASK_SLOT_SHORTCUT_ACTIONS = [
  ShortcutAction.OpenAgentTask1,
  ShortcutAction.OpenAgentTask2,
  ShortcutAction.OpenAgentTask3,
  ShortcutAction.OpenAgentTask4,
  ShortcutAction.OpenAgentTask5,
  ShortcutAction.OpenAgentTask6,
  ShortcutAction.OpenAgentTask7,
  ShortcutAction.OpenAgentTask8,
  ShortcutAction.OpenAgentTask9,
] as const;

const SETTINGS_TAB_SHORTCUT_ACTIONS: Array<{
  action: ShortcutAction;
  initialTab: NonNullable<SettingsOpenOptions['initialTab']>;
}> = [
  { action: ShortcutAction.OpenSettingsGeneral, initialTab: SettingsTabId.General },
  { action: ShortcutAction.OpenSettingsAppearance, initialTab: SettingsTabId.Appearance },
  { action: ShortcutAction.OpenSettingsDesktopCompanion, initialTab: OpenSettingsTab.DesktopCompanion },
  { action: ShortcutAction.OpenSettingsModel, initialTab: SettingsTabId.Model },
  { action: ShortcutAction.OpenSettingsIm, initialTab: SettingsTabId.Im },
  { action: ShortcutAction.OpenSettingsBrowser, initialTab: SettingsTabId.BrowserWebAccess },
  { action: ShortcutAction.OpenSettingsEmail, initialTab: SettingsTabId.Email },
  { action: ShortcutAction.OpenSettingsMemory, initialTab: SettingsTabId.CoworkMemory },
  { action: ShortcutAction.OpenSettingsPlugins, initialTab: SettingsTabId.Plugins },
  { action: ShortcutAction.OpenSettingsDataPrivacy, initialTab: SettingsTabId.DataPrivacy },
  { action: ShortcutAction.OpenSettingsAbout, initialTab: SettingsTabId.About },
];

/** Used for config + i18n init; longer on Windows where main-process IPC can stall during cold start. */
const INIT_STEP_TIMEOUT_MS_WINDOWS = 24_000;
const INIT_STEP_TIMEOUT_MS_DEFAULT = 16_000;
/** Field evidence (2026-08): early renderer↔main invokes can stall ~25-30s and
 * then recover, so retries with fresh invokes rescue startup where a single
 * long timeout cannot. */
const INIT_STEP_RETRY_TIMEOUT_MS = 8_000;
const INIT_CONFIG_MAX_ATTEMPTS = 3;
const INIT_AUTO_RETRY_DELAY_MS = 8_000;
const INIT_AUTO_RETRY_MAX = 2;
const INIT_CONFIG_REPAIR_DELAY_MS = 15_000;
const INIT_CONFIG_REPAIR_MAX = 4;
const INIT_REQUIRED_GATE_MAX_ATTEMPTS = 2;
/** Defer startup update check (which may hash cached installers) past first paint and engine boot. */
const APP_UPDATE_STARTUP_DELAY_MS = 5_000;

export const InitPassMode = {
  Startup: 'startup',
  Retry: 'retry',
  Repair: 'repair',
} as const;
export type InitPassMode = typeof InitPassMode[keyof typeof InitPassMode];

const logAppUpdateRendererLifecycle = (
  message: string,
  level: 'debug' | 'warn' = 'debug',
): void => {
  if (level === 'warn') {
    console.warn(`[AppUpdate] ${message}`);
  } else {
    console.debug(`[AppUpdate] ${message}`);
  }
  try {
    window.electron?.log?.fromRenderer?.(level, 'AppUpdate', message);
  } catch {
    // Best-effort diagnostic only.
  }
};

const App: React.FC = () => {
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const [remoteControlGeneration, setRemoteControlGeneration] = useState<number | null>(null);
  const [pendingRemoteControl, setPendingRemoteControl] = useState<number | null>(null);
  const [sidebarBatchMode, setSidebarBatchMode] = useState(false);
  const handleRemoteControlOpen = useCallback((open: boolean) => {
    setRemoteControlGeneration(open ? accountGeneration : null);
  }, [accountGeneration]);
  useLayoutEffect(() => {
    setRemoteControlGeneration(null);
    setPendingRemoteControl(null);
    remoteSettingsService.invalidate();
    coworkService.accountChanged();
  }, [accountGeneration]);

  const [showSettings, setShowSettings] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [settingsOptions, setSettingsOptions] = useState<SettingsOpenOptions & { requestId: number }>({ requestId: 0 });
  const [requestedView, setMainView] = useState<MainView>(MainView.Cowork);
  const [activePluginPanel, setActivePluginPanel] = useState<DshEmbeddedPluginTarget | null>(null);
  const [expertRequest, setExpertRequest] = useState<{ presetId: string }>();
  const [libraryNavigationRequest, setLibraryNavigationRequest] = useState<{
    source: LibrarySourceFilter;
    requestId: number;
  }>({
    source: LibrarySourceFilter.Local,
    requestId: 0,
  });
  const [isInitialized, setIsInitialized] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const {
    toasts,
    showToast,
    dismissToast,
    pauseToast,
    resumeToast,
  } = useToastQueue();
  const [, forceLanguageRefresh] = useState(0);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [taskFilter, setTaskFilter] = useState<SidebarTaskFilter>(() => ({
    ...DEFAULT_SIDEBAR_TASK_FILTER,
    showScheduled: localStorage.getItem(ScheduledVisibilityKey) !== String(false),
    showDelegated: localStorage.getItem(DelegatedVisibilityKey) !== String(false),
  }));
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateRuntimeState>({
    status: AppUpdateStatus.Idle,
    source: null,
    info: null,
    progress: null,
    readyFilePath: null,
    readyFileHash: null,
    errorMessage: null,
  });
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [currentAppVersion, setCurrentAppVersion] = useState<string | null>(null);
  const [whatsNewInfo, setWhatsNewInfo] = useState<AppUpdateInfo | null>(null);
  const [showUpdateInstallConfirm, setShowUpdateInstallConfirm] = useState(false);
  const [isUpdateCardExpanded, setIsUpdateCardExpanded] = useState(false);
  const [isUserInitiatedUpdateFlowActive, setIsUserInitiatedUpdateFlowActive] = useState(false);
  const [privacyAgreed, setPrivacyAgreed] = useState<boolean | null>(null);
  // Start blocked on mount so secondary startup pop-ups wait until LaunchAdModal
  // finishes its initial eligibility check (or settles via its guard timer).
  const [isLaunchAdBlocking, setIsLaunchAdBlocking] = useState(true);
  const [isNewUserOnboardingDismissed, setIsNewUserOnboardingDismissed] = useState(false);
  const [enterpriseConfig, setEnterpriseConfig] = useState<{
    ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
    disableUpdate?: boolean;
  } | null>(null);
  const [enterpriseConfigLoaded, setEnterpriseConfigLoaded] = useState(false);
  const askAiFocusTimerRef = useRef<number | null>(null);
  const hasInitialized = useRef(false);
  const hasReportedAppStartedRef = useRef(false);
  const initPassRunningRef = useRef(false);
  const initRetryTimerRef = useRef<number | null>(null);
  const initAutoRetryCountRef = useRef(0);
  const initRepairCountRef = useRef(0);
  const requiredStartupGatesReadyRef = useRef(false);
  const coreStartupServicesInitializedRef = useRef(false);
  const enterpriseGateRequestIdRef = useRef(0);
  const privacyGateRequestIdRef = useRef(0);
  const authAccessGateRequestIdRef = useRef(0);
  const workspaceServicesBootstrappedRef = useRef(false);
  const isUserInitiatedUpdateFlowActiveRef = useRef(false);
  const dispatch = useDispatch();
  const defaultSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const workbench = useWorkbenchAccess();
  const canReceiveDraft = useSelector(({ cowork }: RootState) => !cowork.remoteManaged
    && !cowork.currentSession?.readOnlyHistory && !cowork.currentSession?.historyRecoveryToken
    && !cowork.currentSession?.legacyContinuationToken);
  const pendingPermission = useSelector(selectFirstCurrentSessionPendingPermission);
  const pendingPermissions = useSelector(selectPendingPermissions);
  const authUser = useSelector((state: RootState) => state.auth.user);
  const authIsLoading = useSelector((state: RootState) => state.auth.isLoading);
  const authIsLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  useTeamSkillSync(authIsLoggedIn);
  const hiddenKeys = useSelector((state: RootState) => state.auth.isLoggedIn
    ? state.enterpriseAccount.context?.clientFeaturePolicy?.hiddenKeys : undefined, shallowEqual);
  const visibility = useMemo(() => clientVisibility(hiddenKeys ? { hiddenKeys } : undefined), [hiddenKeys]);
  const mainView = visibility.resolve(requestedView);
  useEffect(() => {
    if (requestedView !== mainView) setMainView(mainView);
  }, [mainView, requestedView]);
  const settingsConfig = useMemo(() => ({
    ...enterpriseConfig, ui: { ...enterpriseConfig?.ui, ...visibility.settings },
  }), [enterpriseConfig, visibility]);
  const authSessionStatus = useSelector((state: RootState) => state.auth.sessionStatus);
  const authAccessState = useSelector((state: RootState) => state.auth.accessState);
  const isEnterpriseAccount = useSelector(selectIsEnterpriseAccount);
  const isWindows = window.electron.platform === 'win32';
  const [minimizedPermissionIds, setMinimizedPermissionIds] = useState<string[]>([]);
  const isPendingPermissionMinimized = pendingPermission
    ? minimizedPermissionIds.includes(pendingPermission.requestId)
    : false;
  const isPermissionModalOpen = pendingPermission !== null && !isPendingPermissionMinimized;
  const isUpdateInteractionBlocked = shouldBlockAppInteractionForUpdate(
    isUserInitiatedUpdateFlowActive,
    appUpdateState.status,
  );
  const authGate = resolveRendererAuthGateState({
    accessState: authAccessState,
    authIsLoading,
    authIsLoggedIn,
    authHasUser: Boolean(authUser),
    authSessionStatus,
    enterpriseLoginHidden: enterpriseConfig?.ui?.login === 'hide',
    privacyAgreed,
    isNewUserOnboardingDismissed,
    isUpdateInteractionBlocked,
  });
  const isForcedLoginLoading = authGate.mode === RendererAuthGateMode.Loading;
  const isForcedLoginBlocked = authGate.mode === RendererAuthGateMode.ForcedLogin;
  const isAuthGateRestricted = isForcedLoginLoading || isForcedLoginBlocked;
  const shouldShowNewUserOnboarding = authGate.mode === RendererAuthGateMode.LegacyFirstRun;
  useEffect(() => {
    if (isInitialized && !isAuthGateRestricted) return watchWecomRecovery(accountGeneration);
  }, [accountGeneration, isInitialized, isAuthGateRestricted]);

  const loadedAccountGeneration = useRef(accountGeneration);
  useEffect(() => {
    if (!isInitialized || isAuthGateRestricted || loadedAccountGeneration.current === accountGeneration) return;
    loadedAccountGeneration.current = accountGeneration;
    void scheduledTaskService.refreshNotices();
    void Promise.all([agentService.loadAgents(), coworkService.loadSessions()]).catch(error => {
      console.warn('[App] Failed to load tasks after account change', error);
    });
  }, [accountGeneration, isAuthGateRestricted, isInitialized]);

  // The agent's Office tools edit the file open in the artifact panel in place.
  useEffect(() => installOfficeAgentBridges(), []);

  // Back/forward history of viewed sessions, used by swipes and mouse side buttons.
  useEffect(() => sessionNavigationService.start(), []);

  useEffect(() => {
    if (!shouldShowNewUserOnboarding) return;
    console.log('[Onboarding] showing first-run login');
    reportOnboardingAction('guide_exposure', {
      source: 'first_run_gate',
    });
    setMainView(MainView.Cowork);
    setIsSidebarCollapsed(false);
  }, [shouldShowNewUserOnboarding]);

  const waitWithTimeout = useCallback(
    async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
      return await new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        promise.then(
          (value) => {
            window.clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            window.clearTimeout(timer);
            reject(error);
          }
        );
      });
    },
    []
  );

  // 初始化应用
  const applyConfigToApp = useCallback((log?: (label: string) => void) => applyAppConfigToStore(log), []);

  const runInitPassRef = useRef<(mode: InitPassMode) => void>(() => {});

  const runInitPass = useCallback(async (mode: InitPassMode): Promise<void> => {
    if (initPassRunningRef.current) {
      return;
    }
    initPassRunningRef.current = true;
    if (initRetryTimerRef.current !== null) {
      window.clearTimeout(initRetryTimerRef.current);
      initRetryTimerRef.current = null;
    }

    const t0 = performance.now();
    const log = (level: 'info' | 'error', label: string) => {
      const elapsed = Math.round(performance.now() - t0);
      const msg = `initializeApp: ${label} (+${elapsed}ms)`;
      if (level === 'error') {
        console.error(`[App] ${msg}`);
      } else {
        console.info(`[App] ${msg}`);
      }
      try { window.electron?.log?.fromRenderer?.(level, 'App', msg); } catch { /* preload may not expose this yet */ }
    };
    const mark = (label: string) => log('info', label);
    const markError = (label: string) => log('error', label);

    const scheduleNextPass = (nextMode: InitPassMode, delayMs: number) => {
      initRetryTimerRef.current = window.setTimeout(() => {
        initRetryTimerRef.current = null;
        runInitPassRef.current(nextMode);
      }, delayMs);
    };

    // Runs one init step; retries issue a FRESH invoke because a timed-out
    // promise is left running (its late completion must stay harmless).
    const runStep = async (
      label: string,
      run: () => Promise<unknown>,
      opts: { attempts: number; firstTimeoutMs: number },
    ): Promise<boolean> => {
      for (let attempt = 1; attempt <= opts.attempts; attempt++) {
        const timeoutMs = attempt === 1 ? opts.firstTimeoutMs : INIT_STEP_RETRY_TIMEOUT_MS;
        try {
          await waitWithTimeout(run(), timeoutMs, label);
          if (attempt > 1) {
            mark(`${label} recovered on attempt ${attempt}`);
          }
          return true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          markError(`${label} attempt ${attempt}/${opts.attempts} failed: ${msg}`);
        }
      }
      return false;
    };

    const finishShell = (providerModelCount: number, readyLabel: string) => {
      if (!requiredStartupGatesReadyRef.current) {
        throw new Error('Required privacy and enterprise startup gates are unresolved.');
      }
      setIsInitialized(true);
      setInitError(null);
      mark(readyLabel);
      if (!hasReportedAppStartedRef.current) {
        hasReportedAppStartedRef.current = true;
        void reportYdAnalyzer({
          action: LogReporterAction.AppStarted,
          providerModelCount,
          hasLoggedInUser: !!store.getState().auth.user?.yid,
          authAccessPolicy: store.getState().auth.accessState?.policy,
        });
      }
    };

    try {
      mark(`start (mode=${mode})`);
      document.documentElement.classList.add(`platform-${window.electron.platform}`);

      const initTimeoutMs =
        window.electron.platform === 'win32'
          ? INIT_STEP_TIMEOUT_MS_WINDOWS
          : INIT_STEP_TIMEOUT_MS_DEFAULT;
      const isRepair = mode === InitPassMode.Repair;

      // Privacy consent and enterprise UI policy are authorization gates, not
      // optional startup data. Resolve them before any degraded/default-config
      // path can expose the application shell. Both calls run in parallel and
      // use fresh IPC invokes on retry to recover from an early renderer/main
      // handshake stall.
      if (!requiredStartupGatesReadyRef.current) {
        const [enterpriseReady, privacyReady, authAccessReady] = await Promise.all([
          runStep('enterprise.getConfig', async () => {
            const requestId = beginLatestAsyncRequest(enterpriseGateRequestIdRef);
            const result = await window.electron.enterprise.getConfig();
            if (!isLatestAsyncRequest(enterpriseGateRequestIdRef, requestId)) return;
            if (!result.success) {
              throw new Error(result.error || 'Enterprise UI config is unavailable.');
            }
            setEnterpriseConfig(result.config);
            setEnterpriseConfigLoaded(true);
          }, {
            attempts: INIT_REQUIRED_GATE_MAX_ATTEMPTS,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
          runStep('privacy check', async () => {
            const requestId = beginLatestAsyncRequest(privacyGateRequestIdRef);
            const agreed = await window.electron.store.get('privacy_agreed');
            if (!isLatestAsyncRequest(privacyGateRequestIdRef, requestId)) return;
            setPrivacyAgreed(agreed === true);
          }, {
            attempts: INIT_REQUIRED_GATE_MAX_ATTEMPTS,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
          runStep('auth.getAccessState', async () => {
            const requestId = beginLatestAsyncRequest(authAccessGateRequestIdRef);
            const state = typeof window.electron?.auth?.getAccessState === 'function'
              ? await window.electron.auth.getAccessState()
              : {
                policy: AuthAccessPolicy.LegacyOptional,
                loginRequired: false,
                blocked: false,
                reason: null,
              };
            if (!isLatestAsyncRequest(authAccessGateRequestIdRef, requestId)) return;
            dispatch(setAuthAccessState(state));
          }, {
            attempts: INIT_REQUIRED_GATE_MAX_ATTEMPTS,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
        ]);
        if (!enterpriseReady || !privacyReady || !authAccessReady) {
          throw new Error(
            `Required startup gates unavailable (enterprise=${enterpriseReady}, privacy=${privacyReady}, authAccess=${authAccessReady}).`,
          );
        }
        requiredStartupGatesReadyRef.current = true;
        mark('required privacy, enterprise, and auth access gates done');
      }

      mark('configService.init begin');
      const configReady = await runStep('configService.init', () => configService.init(), {
        attempts: isRepair ? 2 : INIT_CONFIG_MAX_ATTEMPTS,
        firstTimeoutMs: isRepair ? INIT_STEP_RETRY_TIMEOUT_MS : initTimeoutMs,
      });

      if (!configReady) {
        if (isRepair) {
          if (initRepairCountRef.current < INIT_CONFIG_REPAIR_MAX) {
            initRepairCountRef.current += 1;
            markError(`config repair still failing — retry ${initRepairCountRef.current}/${INIT_CONFIG_REPAIR_MAX} in ${INIT_CONFIG_REPAIR_DELAY_MS}ms`);
            scheduleNextPass(InitPassMode.Repair, INIT_CONFIG_REPAIR_DELAY_MS);
          } else {
            markError('config repair attempts exhausted — app keeps default config until next launch');
          }
          return;
        }
        // Keep the application usable on defaults while a background pass
        // repairs persisted config. Core services still initialize below so
        // auth/listeners and scheduled tasks are never skipped.
        markError('configService.init unavailable — starting with default config, background repair scheduled');
        initRepairCountRef.current = 1;
      } else {
        mark('configService.init done');
      }

      if (isRepair) {
        const repairedModels = applyConfigToApp(mark);
        const repairedConfig = configService.getConfig();
        themeService.applyPersistedSelection({
          mode: repairedConfig.theme,
          themeId: repairedConfig.themeId,
        });
        i18nService.setLanguage(repairedConfig.language, { persist: false });
        mark(`config repaired and applied (${repairedModels.length} provider models)`);
        return;
      }

      if (!coreStartupServicesInitializedRef.current) {
        themeService.initialize();
        mark('themeService done');

        // Pre-warm Cowork session/config/engine snapshots while i18n and auth
        // hydrate when the workspace is not blocked by the forced-login gate.
        if (!store.getState().auth.accessState?.blocked) {
          workspaceServicesBootstrappedRef.current = true;
          void coworkService.init();
        }

        mark('i18nService + authService init begin');
        const [i18nReady, authReady] = await Promise.all([
          runStep('i18nService.initialize', () => i18nService.initialize(), {
            // Keep one invocation alive after a timeout. Starting a concurrent
            // locale initialization would let late IPC results race each other.
            attempts: 1,
            firstTimeoutMs: initTimeoutMs,
          }),
          // Single attempt: authService.init() re-entry tears down listeners, so a
          // concurrent retry could stack them; its in-flight run self-completes
          // once IPC recovers.
          runStep('authService.init', () => authService.init(), {
            attempts: 1,
            firstTimeoutMs: INIT_STEP_RETRY_TIMEOUT_MS,
          }),
        ]);
        mark(i18nReady ? 'i18nService.initialize done' : 'i18nService.initialize degraded — using persisted language hint');
        mark(authReady ? 'authService.init done' : 'authService.init pending (auth restore completes in background)');
        coreStartupServicesInitializedRef.current = true;
      }

      const providerModels = applyConfigToApp(mark);
      mark('model resolution done');

      finishShell(
        providerModels.length,
        configReady ? 'shell ready' : 'shell ready (degraded: default config)',
      );

      if (!store.getState().auth.accessState?.blocked) {
        void waitWithTimeout(scheduledTaskService.init(), 5000, 'scheduledTaskService.init').catch((error) => {
          console.error('[App] initializeApp: scheduledTaskService.init failed:', error);
        });
      }

      if (!configReady) {
        // Schedule only after the startup pass releases its in-flight guard;
        // otherwise a slow core-service init can consume and lose the timer.
        scheduleNextPass(InitPassMode.Repair, INIT_CONFIG_REPAIR_DELAY_MS);
      }

    } catch (error) {
      const elapsed = Math.round(performance.now() - t0);
      const msg = error instanceof Error ? error.message : String(error);
      const detail = `initializeApp FAILED after ${elapsed}ms (mode=${mode}): ${msg}`;
      console.error(`[App] ${detail}`);
      try { window.electron?.log?.fromRenderer?.('error', 'App', detail); } catch { /* best-effort */ }
      if (mode === InitPassMode.Repair) {
        // The shell is already up in degraded mode — never replace it with the
        // error page from a background pass.
        return;
      }
      setInitError(i18nService.t('initializationError'));
      setIsInitialized(true);
      if (initAutoRetryCountRef.current < INIT_AUTO_RETRY_MAX) {
        initAutoRetryCountRef.current += 1;
        markError(`scheduling automatic init retry ${initAutoRetryCountRef.current}/${INIT_AUTO_RETRY_MAX} in ${INIT_AUTO_RETRY_DELAY_MS}ms`);
        // Retries silently behind the error page; success swaps straight into
        // the app without flashing the loading screen.
        scheduleNextPass(InitPassMode.Retry, INIT_AUTO_RETRY_DELAY_MS);
      }
    } finally {
      initPassRunningRef.current = false;
    }
  }, [applyConfigToApp, dispatch, waitWithTimeout]);

  useEffect(() => {
    runInitPassRef.current = (mode: InitPassMode) => { void runInitPass(mode); };
  }, [runInitPass]);

  const handleInitRetry = useCallback(() => {
    if (initPassRunningRef.current) {
      return;
    }
    initAutoRetryCountRef.current = 0;
    setInitError(null);
    setIsInitialized(false);
    void runInitPass(InitPassMode.Retry);
  }, [runInitPass]);

  useEffect(() => {
    if (hasInitialized.current) {
      return;
    }
    hasInitialized.current = true;
    void runInitPass(InitPassMode.Startup);
  }, [runInitPass]);

  useEffect(() => () => {
    if (initRetryTimerRef.current !== null) {
      window.clearTimeout(initRetryTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      forceLanguageRefresh((prev) => prev + 1);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!isInitialized || isAuthGateRestricted) return;
    if (workspaceServicesBootstrappedRef.current) return;
    workspaceServicesBootstrappedRef.current = true;
    void coworkService.init();
    void waitWithTimeout(scheduledTaskService.init(), 5000, 'scheduledTaskService.init').catch((error) => {
      console.error('[App] post-login scheduledTaskService.init failed:', error);
    });
  }, [isInitialized, isAuthGateRestricted, waitWithTimeout]);

  useEffect(() => {
    if (isForcedLoginBlocked) {
      workspaceServicesBootstrappedRef.current = false;
      setShowSettings(false);
      setShowFeedback(false);
    }
  }, [isForcedLoginBlocked]);

  useEffect(() => {
    if (authUser) {
      void authService.fetchProfileSummary();
    }
  }, [authUser]);

  // Listen for Copilot token auto-refresh events from the main process
  useEffect(() => {
    const removeListener = window.electron.githubCopilot.onTokenUpdated(({ token, baseUrl }) => {
      console.log('[App] received Copilot token update from main process');
      apiService.setProviderRuntimeCredential(ProviderName.Copilot, {
        apiKey: token,
        ...(baseUrl ? { baseUrl } : {}),
      });
    });
    return removeListener;
  }, []);

  // Network status monitoring
  useEffect(() => {
    const handleOnline = () => {
      console.log('[Renderer] Network online');
      window.electron.networkStatus.send(NetworkStatus.Online);
      void authService.recoverAccount();
    };

    const handleOffline = () => {
      console.log('[Renderer] Network offline');
      window.electron.networkStatus.send(NetworkStatus.Offline);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!isInitialized || !defaultSelectedModel?.id) return;
    const config = configService.getConfig();
    if (
      config.model.defaultModel === defaultSelectedModel.id
      && (config.model.defaultModelProvider ?? '') === (defaultSelectedModel.providerKey ?? '')
    ) {
      return;
    }
    void configService.updateConfig({
      model: {
        ...config.model,
        defaultModel: defaultSelectedModel.id,
        defaultModelProvider: defaultSelectedModel.providerKey,
      },
    });
  }, [isInitialized, defaultSelectedModel?.id, defaultSelectedModel?.providerKey]);

  const handleShowSettings = useCallback((options?: SettingsOpenOptions) => {
    if (!settingsTabTarget(options?.initialTab, settingsConfig.ui)) return;
    setRemoteControlGeneration(null);
    setPendingRemoteControl(null);
    setSettingsOptions((current) => ({
      initialTab: options?.initialTab,
      openComputerUse: options?.openComputerUse,
      initialMemoryAgentId: options?.initialMemoryAgentId,
      notice: options?.notice,
      noticeI18nKey: options?.noticeI18nKey,
      noticeExtra: options?.noticeExtra,
      requestId: current.requestId + 1,
    }));
    setShowSettings(true);
  }, [settingsConfig]);

  const handleShowSkills = useCallback(() => {
    if (!visibility.allows(MainView.Skills)) return;
    setMainView(MainView.Skills);
  }, [visibility]);

  const handleShowCowork = useCallback(() => {
    setMainView(MainView.Cowork);
  }, []);

  useEffect(() => {
    window.addEventListener(OpenRunConversation, handleShowCowork);
    return () => window.removeEventListener(OpenRunConversation, handleShowCowork);
  }, [handleShowCowork]);

  const [runTarget, setRunTarget] = useState<{ generation: number; ids?: string[]; nonce: number }>();
  const handleShowScheduledTasks = useCallback((ids?: string[]) => {
    if (!visibility.allows(MainView.ScheduledTasks)) return;
    setRunTarget(previous => ({ generation: accountGeneration, ids, nonce: (previous?.nonce ?? 0) + 1 }));
    setMainView(MainView.ScheduledTasks);
  }, [accountGeneration, visibility]);

  const handleShowMcp = useCallback(() => {
    if (!visibility.allows(MainView.Connectors)) return;
    setMainView(MainView.Connectors);
  }, [visibility]);

  const handleShowLibrary = useCallback(() => {
    if (!visibility.allows(MainView.Library)) return;
    setLibraryNavigationRequest(current => ({
      source: LibrarySourceFilter.Local,
      requestId: current.requestId + 1,
    }));
    setMainView(MainView.Library);
  }, [visibility]);

  const handlePluginDraft = useCallback((text: string) => {
    const { auth, cowork } = store.getState();
    if (auth.accountGeneration !== accountGeneration || cowork.currentSession?.id !== (currentSessionId ?? undefined)) return;
    const sessionId = currentSessionId || '__home__';
    const draft = appendPluginDraft(cowork.draftPrompts[sessionId] ?? '', text);
    dispatch(setDraftPrompt({ sessionId, draft }));
    setMainView(MainView.Cowork);
  }, [accountGeneration, currentSessionId, dispatch]);

  const handleSelectPluginPanel = useCallback((target: DshEmbeddedPluginTarget) => {
    setActivePluginPanel(target);
    setMainView(MainView.PluginPanel);
  }, []);

  useEffect(() => {
    const handleOpenEmbeddedPlugin = (event: Event): void => {
      const detail = (event as CustomEvent<DshEmbeddedPluginTarget>).detail;
      if (!detail?.panelId) return;
      setShowSettings(false);
      setActivePluginPanel(detail);
      setMainView(MainView.PluginPanel);
    };
    const handlePluginsChanged = (event: Event): void => {
      const detail = (event as CustomEvent<DshPluginsChangedDetail>).detail;
      if (!detail?.plugins) return;
      setActivePluginPanel((current) => {
        if (!current) return current;
        const stillEnabled = detail.plugins!.some(entry => pluginOwnsPanel(entry, current));
        if (!stillEnabled) {
          setMainView((view) => (view === MainView.PluginPanel ? MainView.Cowork : view));
          return null;
        }
        return current;
      });
    };
    window.addEventListener(DSH_OPEN_EMBEDDED_PLUGIN_EVENT, handleOpenEmbeddedPlugin);
    window.addEventListener(DSH_PLUGINS_CHANGED_EVENT, handlePluginsChanged);
    return () => {
      window.removeEventListener(DSH_OPEN_EMBEDDED_PLUGIN_EVENT, handleOpenEmbeddedPlugin);
      window.removeEventListener(DSH_PLUGINS_CHANGED_EVENT, handlePluginsChanged);
    };
  }, []);

  // Keep third-party DSH plugin models synchronized with Redux on startup,
  // DSH host readiness/reconnect, and plugin install/toggle/update/remove.
  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let retryCount = 0;
    const MAX_STARTUP_RETRIES = 4;

    const loadPluginModels = async (forceRefresh = false): Promise<void> => {
      try {
        const res = await dshHostService.listPluginModels({ forceRefresh });
        if (!active) return;
        if (res?.ok) {
          dispatch(setDshPluginModels(mapDshPluginModelsToStoreModels(res.models)));
          return;
        }
        if (retryCount < MAX_STARTUP_RETRIES) {
          retryCount += 1;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (active) void loadPluginModels(false);
          }, 2500);
        }
      } catch {
        // Best-effort sync; keep existing models on transient IPC errors.
      }
    };

    const scheduleRefresh = (): void => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (active) void loadPluginModels(true);
      }, 300);
    };

    void loadPluginModels(false);
    const unsubscribeConn = dshHostService.onConnectionChanged(scheduleRefresh);
    const unsubscribeHostPlugins = dshHostService.onPluginsChanged(scheduleRefresh);
    window.addEventListener(DSH_PLUGINS_CHANGED_EVENT, scheduleRefresh);

    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
      unsubscribeConn();
      unsubscribeHostPlugins();
      window.removeEventListener(DSH_PLUGINS_CHANGED_EVENT, scheduleRefresh);
    };
  }, [dispatch]);

  // Preload session header extension settings and catalog on app startup so
  // opening a conversation renders the final view switcher on the first frame.
  useEffect(() => warmupSessionExtensions(), []);

  useEffect(() => {
    const handleOpenCloudLibrary = (): void => {
      if (!visibility.allows(MainView.Library)) return;
      setLibraryNavigationRequest(current => ({
        source: LibrarySourceFilter.Cloud,
        requestId: current.requestId + 1,
      }));
      setMainView(MainView.Library);
    };
    window.addEventListener(LibraryNavigationEvent.OpenCloud, handleOpenCloudLibrary);
    return () => {
      window.removeEventListener(LibraryNavigationEvent.OpenCloud, handleOpenCloudLibrary);
    };
  }, [visibility]);

  const handleOpenLibrarySession = useCallback((session: LibrarySessionRef) => {
    setMainView(MainView.Cowork);
    void coworkService.loadSession(session.sessionId).then(loaded => {
      if (!loaded || !session.sessionArtifactId) return;
      dispatch(openArtifactPreviewTab({
        sessionId: session.sessionId,
        artifactId: session.sessionArtifactId,
      }));
    });
  }, [dispatch]);

  const handleShowKits = useCallback(() => {
    if (!visibility.allows(MainView.Kits)) return;
    setMainView(MainView.Kits);
  }, [visibility]);

  const handleShowExperts = useCallback((event?: Event) => {
    if (!ENABLE_EXPERT_PLAZA_UI || !visibility.allows(MainView.Experts)) return;
    const presetId = (event as CustomEvent<{ presetId?: unknown }> | undefined)?.detail?.presetId;
    setExpertRequest(typeof presetId === 'string' ? { presetId } : undefined);
    setMainView(MainView.Experts);
  }, [visibility]);

  useEffect(() => {
    window.addEventListener(ExpertUiEvent.OpenPlaza, handleShowExperts);
    return () => {
      window.removeEventListener(ExpertUiEvent.OpenPlaza, handleShowExperts);
    };
  }, [handleShowExperts]);

  const handleExpertSummon = useCallback((agent: Agent, prompt: string, reference?: PreparedImageExampleReference) => {
    openExpertDraft(agent, prompt);
    if (reference) {
      dispatch(setDraftAttachments({ draftKey: ImageCreation.HomeDraft, attachments: [{
        path: reference.localPath, name: reference.name, isImage: true,
        dataUrl: `data:${reference.mimeType};base64,${reference.base64Data}`,
      }] }));
    }
    setMainView(MainView.Cowork);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { resetCollaborationMode: true, text: prompt },
      }));
    }, 0);
  }, [dispatch]);

  const handleSkillsConnectorsSectionChange = useCallback((section: SkillsConnectorsSection) => {
    if (section === SkillsConnectorsSection.Connectors) {
      handleShowMcp();
    } else if (section === SkillsConnectorsSection.Kits) {
      handleShowKits();
    } else {
      handleShowSkills();
    }
  }, [handleShowKits, handleShowMcp, handleShowSkills]);

  const openHomeWithKit = useCallback((kitId: string, text?: string) => {
    dispatch(setActiveKitIds([kitId]));
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(clearSelection());
    if (text !== undefined) {
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      // Set the draft prompt before switching view, so that when CoworkPromptInput
      // mounts/updates with draftKey='__home__', it picks up the text.
      dispatch(setDraftPrompt({ sessionId: '__home__', draft: text }));
    }
    dispatch(setDraftKitIds({ draftKey: '__home__', kitIds: [kitId] }));
    setMainView(MainView.Cowork);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        // Without text, keep any existing home draft and just focus with the kit selected
        detail: text !== undefined ? { resetCollaborationMode: true, text } : { clear: false },
      }));
    }, 0);
  }, [dispatch]);

  const handleKitTryAsking = useCallback((text: string, kitId: string) => {
    openHomeWithKit(kitId, text);
  }, [openHomeWithKit]);

  const handleKitUse = useCallback((kitId: string) => {
    openHomeWithKit(kitId);
  }, [openHomeWithKit]);

  const handleSkillUse = useCallback((skillId: string) => {
    dispatch(setActiveSkillIds([skillId]));
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(clearSelection());
    dispatch(setDraftSkillIds({ draftKey: '__home__', skillIds: [skillId] }));
    setMainView(MainView.Cowork);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: false },
      }));
    }, 0);
  }, [dispatch]);

  const handleToggleSidebar = useCallback(() => {
    const nextCollapsed = !isSidebarCollapsed;
    const message = `sidebar toggle requested activeView=${mainView} nextCollapsed=${nextCollapsed} platform=${window.electron.platform}`;
    console.debug(`[AppLayout] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'AppLayout', message);
    } catch {
      // Logging should never block sidebar interactions.
    }
    void reportYdAnalyzer({
      action: LogReporterAction.SidebarAction,
      source: 'home_sidebar',
      actionType: isSidebarCollapsed ? 'expand_sidebar' : 'collapse_sidebar',
      activeView: mainView,
      isCollapsed: isSidebarCollapsed,
    });
    setIsSidebarCollapsed((prev) => !prev);
  }, [isSidebarCollapsed, mainView]);

  const handleTaskFilterChange = useCallback((nextFilter: SidebarTaskFilter) => {
    if (nextFilter.status === taskFilter.status && nextFilter.time === taskFilter.time
      && (nextFilter.showScheduled !== false) === (taskFilter.showScheduled !== false)
      && (nextFilter.showDelegated !== false) === (taskFilter.showDelegated !== false)) return;
    localStorage.setItem(ScheduledVisibilityKey, String(nextFilter.showScheduled !== false));
    localStorage.setItem(DelegatedVisibilityKey, String(nextFilter.showDelegated !== false));
    const message = `task filter change requested activeView=${mainView} status=${nextFilter.status} time=${nextFilter.time} platform=${window.electron.platform}`;
    console.debug(`[TaskFilter] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'TaskFilter', message);
    } catch {
      // Diagnostics must never block the sidebar interaction.
    }
    void reportYdAnalyzer({
      action: LogReporterAction.SidebarAction,
      source: 'home_sidebar',
      actionType: 'task_filter_change',
      activeView: mainView,
      isCollapsed: isSidebarCollapsed,
      filterStatus: nextFilter.status,
      filterTime: nextFilter.time,
    });
    setTaskFilter(nextFilter);
  }, [isSidebarCollapsed, mainView, taskFilter]);

  const handleOpenTaskSearch = useCallback(() => {
    void reportYdAnalyzer({
      action: LogReporterAction.SidebarAction,
      source: 'home_sidebar',
      actionType: 'open_search',
      activeView: mainView,
      isCollapsed: isSidebarCollapsed,
    });
    window.dispatchEvent(new CustomEvent<CoworkTaskSearchRequestEventDetail>(
      CoworkUiEvent.ShortcutSearch,
      { detail: { source: CoworkTaskSearchRequestSource.WindowsTitleBar } },
    ));
  }, [isSidebarCollapsed, mainView]);

  const handleNewChat = useCallback(() => {
    // Only clear when already on home (no session) — preserve __home__ draft when returning from a session
    const shouldClearInput = mainView === MainView.Cowork && !currentSessionId;
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(clearSelection());
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    setMainView(MainView.Cowork);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: shouldClearInput, resetCollaborationMode: true },
      }));
    }, 0);
  }, [dispatch, mainView, currentSessionId]);

  // In-app links from ads and other server-configured entries (lobsterai://settings/…, lobsterai://view/…).
  useEffect(() => {
    const handleDeepLink = (event: Event) => {
      if (isAuthGateRestricted) return;
      const target = (event as CustomEvent<AppDeepLinkTarget>).detail;
      if (!target) return;
      cancelPendingCoworkDeepLink();
      if (target.kind === RemoteControlDeepLink) {
        if (ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC) setPendingRemoteControl(accountGeneration);
        return;
      }
      setPendingRemoteControl(null);
      if (target.kind === 'view' && (!visibility.allows(target.view) || (target.view === MainView.Experts && !ENABLE_EXPERT_PLAZA_UI))) return;
      if (target.kind === 'settings') {
        handleShowSettings({ initialTab: target.tab });
        return;
      }
      setShowSettings(false);
      if (target.view === MainView.Cowork) {
        if (target.modelId || target.prefillPrompt) {
          const shouldClearInput = mainView === MainView.Cowork && !currentSessionId;
          void executeCoworkDeepLink({
            modelId: target.modelId,
            prefillPrompt: target.prefillPrompt,
            shouldClearInput,
            onOpenCowork: () => setMainView(MainView.Cowork),
          });
        } else {
          handleNewChat();
        }
      } else if (target.view === MainView.Experts) handleShowExperts();
      else if (target.view === MainView.Library) handleShowLibrary();
      else setMainView(target.view);
    };
    window.addEventListener(AppDeepLinkEvent.Navigate, handleDeepLink);
    return () => window.removeEventListener(AppDeepLinkEvent.Navigate, handleDeepLink);
  }, [accountGeneration, currentSessionId, handleNewChat, handleShowExperts, handleShowLibrary, handleShowSettings, isAuthGateRestricted, mainView, visibility]);

  const handleCreateSkillByChat = useCallback(() => {
    dispatch(setDraftPrompt({ sessionId: '__home__', draft: i18nService.t('skillCreatorPrompt') }));
    coworkService.clearSession();
    dispatch(clearSelection());
    dispatch(setActiveSkillIds([CoreSkillId.SkillCreator]));
    dispatch(setDraftSkillIds({
      draftKey: '__home__',
      skillIds: [CoreSkillId.SkillCreator],
    }));
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    setMainView(MainView.Cowork);
  }, [dispatch]);

  const startUserInitiatedUpdateFlow = useCallback((reason: string) => {
    if (!isUserInitiatedUpdateFlowActiveRef.current) {
      logAppUpdateRendererLifecycle(`interaction lock started reason=${reason}`);
    }
    isUserInitiatedUpdateFlowActiveRef.current = true;
    setIsUserInitiatedUpdateFlowActive(true);
  }, []);

  const stopUserInitiatedUpdateFlow = useCallback((reason: string) => {
    if (!isUserInitiatedUpdateFlowActiveRef.current) return;

    isUserInitiatedUpdateFlowActiveRef.current = false;
    setIsUserInitiatedUpdateFlowActive(false);
    logAppUpdateRendererLifecycle(`interaction lock released reason=${reason}`);
  }, []);

  useEffect(() => {
    let mounted = true;

    const loadInitialUpdateState = async () => {
      try {
        const version = await window.electron.appInfo?.getVersion?.();
        if (mounted && typeof version === 'string' && version.trim()) {
          setCurrentAppVersion(version.trim());
        }
      } catch (error) {
        console.warn('[App] failed to read current app version:', error);
      }

      try {
        const state = await window.electron.appUpdate.getState();
        if (mounted) {
          setAppUpdateState(state);
          // A previous install attempt quit the app without completing
          // (e.g. the installer never launched) — re-prompt the user.
          if (state.status === AppUpdateStatus.Ready && state.installIncomplete) {
            setShowUpdateModal(true);
          }
        }
        // Silent installs relaunch the app with no visible install step, so
        // confirm the update happened: a one-time "what's new" dialog when the
        // installed version carried release notes, otherwise a toast.
        const completed = await window.electron.appUpdate.getCompletedUpdate?.();
        if (mounted && completed?.version) {
          const notesInfo = resolveWhatsNewInfo(completed, i18nService.getLanguage());
          if (notesInfo) {
            setWhatsNewInfo(notesInfo);
          } else {
            showToast({
              message: `${i18nService.t('updateInstalledToast')} v${completed.version}`,
              tone: ToastTone.Success,
            });
          }
        }
      } catch (error) {
        console.error('[App] failed to load initial app update state:', error);
      }
    };

    void loadInitialUpdateState();

    const unsubscribe = window.electron.appUpdate.onStateChanged((state) => {
      setAppUpdateState(state);

      // Downloads finish silently into the sidebar card; the interaction lock
      // only spans the install the user explicitly confirmed.
      if (!isAppUpdateInteractionBlockingStatus(state.status)) {
        stopUserInitiatedUpdateFlow(`state=${state.status}`);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [showToast, stopUserInitiatedUpdateFlow]);

  const handleShowLogin = useCallback(() => {
    setRemoteControlGeneration(null);
    if (enterpriseConfig?.ui?.login === 'hide') {
      showToast({
        message: i18nService.t('remoteLoginUnavailable'),
        tone: ToastTone.Warning,
      });
      return;
    }
    const generation = store.getState().auth.accountGeneration;
    const reportFailure = () => {
      if (generation === store.getState().auth.accountGeneration) {
        showToast({
          message: i18nService.t('remoteLoginFailed'),
          tone: ToastTone.Error,
        });
      }
    };
    void authService.login().then(result => { if (!result.success) reportFailure(); }).catch(reportFailure);
  }, [enterpriseConfig, showToast]);

  const handleOpenOwnershipTask = useCallback(async (sessionId: string) => {
    const generation = store.getState().auth.accountGeneration;
    const sequence = ownershipService.getSequence();
    const isCurrent = () => generation === store.getState().auth.accountGeneration && sequence === ownershipService.getSequence();
    const session = await coworkService.loadSession(sessionId, { isCurrent });
    if (!session || !isCurrent()) throw new Error('OWNERSHIP_TASK_UNAVAILABLE');
    setShowSettings(false);
    setMainView(MainView.Cowork);
  }, []);

  const handleOpenLegacyTask = useCallback(async (sessionId: string) => {
    const generation = store.getState().auth.accountGeneration;
    const sequence = ownershipBatchService.getSequence();
    const isCurrent = () => generation === store.getState().auth.accountGeneration && sequence === ownershipBatchService.getSequence();
    const session = await coworkService.loadSession(sessionId, { isCurrent });
    if (!session || !isCurrent()) throw new Error('OWNERSHIP_TASK_UNAVAILABLE');
    setShowSettings(false);
    setMainView(MainView.Cowork);
  }, []);

  const runUpdateCheck = useCallback(async (): Promise<boolean> => {
    try {
      const result = await window.electron.appUpdate.checkNow({ userId: authUser?.yid });
      setAppUpdateState(result.state);
      if (!result.success) {
        console.error('[App] app update check failed:', result.error);
        return false;
      }
      return true;
    } catch (error) {
      console.error('Failed to check app update:', error);
      return false;
    }
  }, [authUser]);

  const updateInfo = appUpdateState.info;

  const handleOpenUpdateModal = useCallback(() => {
    if (!updateInfo) return;

    const message = `update modal requested status=${appUpdateState.status} source=${appUpdateState.source ?? 'none'} version=${updateInfo.latestVersion}`;
    logAppUpdateRendererLifecycle(message);
    setShowUpdateModal(true);
  }, [appUpdateState.source, appUpdateState.status, updateInfo]);

  const handleUpdateFound = useCallback((_info: AppUpdateInfo) => {
    setShowUpdateModal(true);
  }, []);

  const installReadyUpdate = useCallback(async () => {
    if (!updateInfo) return;

    setShowUpdateInstallConfirm(false);
    setShowUpdateModal(false);
    startUserInitiatedUpdateFlow(
      `install-ready version=${updateInfo.latestVersion}`,
    );
    try {
      const installResult = await window.electron.appUpdate.installReady();
      if (!installResult.success) {
        stopUserInitiatedUpdateFlow('install-result-failed');
        showToast({
          message: installResult.error
            ? formatAppUpdateError(installResult.error)
            : i18nService.t('updateInstallFailed'),
          tone: ToastTone.Error,
        });
      }
    } catch (error) {
      stopUserInitiatedUpdateFlow('install-ipc-failed');
      console.error('[AppUpdate] failed to install ready update:', error);
      showToast({
        message: i18nService.t('updateInstallFailed'),
        tone: ToastTone.Error,
      });
    }
  }, [showToast, startUserInitiatedUpdateFlow, stopUserInitiatedUpdateFlow, updateInfo]);

  // Installing quits the app, which cuts short every running turn and
  // scheduled task. The renderer only knows the sessions it has loaded, so the
  // main process is also asked about IM-driven sessions and cron runs.
  const requestInstallReadyUpdate = useCallback(async () => {
    let hasActiveWorkloads = selectHasRunningCoworkSessions(store.getState());
    if (!hasActiveWorkloads) {
      try {
        const result = await window.electron.appUpdate.getActiveWorkloads?.();
        hasActiveWorkloads = result?.hasActiveWorkloads === true;
      } catch (error) {
        console.warn('[AppUpdate] failed to query active workloads before install:', error);
      }
    }
    if (hasActiveWorkloads) {
      logAppUpdateRendererLifecycle('install needs confirmation: tasks are still running');
      setShowUpdateModal(false);
      setShowUpdateInstallConfirm(true);
      return;
    }
    await installReadyUpdate();
  }, [installReadyUpdate]);

  const handleConfirmUpdate = useCallback(async () => {
    if (!updateInfo) return;

    if (appUpdateState.readyFilePath) {
      await requestInstallReadyUpdate();
      return;
    }

    if (isManualDownloadUrl(updateInfo.url)) {
      setShowUpdateModal(false);
      try {
        const result = await window.electron.shell.openExternal(updateInfo.url);
        if (!result.success) {
          showToast({
            message: i18nService.t('updateOpenFailed'),
            tone: ToastTone.Error,
          });
        }
      } catch (error) {
        console.error('Failed to open update url:', error);
        showToast({
          message: i18nService.t('updateOpenFailed'),
          tone: ToastTone.Error,
        });
      }
      return;
    }

    if (appUpdateState.status === AppUpdateStatus.Error || appUpdateState.status === AppUpdateStatus.Available) {
      // The download runs silently in the background; the sidebar card comes
      // back as "ready" once the installer has been verified.
      setShowUpdateModal(false);
      try {
        const retryResult = await window.electron.appUpdate.retryDownload();
        if (
          !retryResult.success
          || retryResult.state.status !== AppUpdateStatus.Downloading
        ) {
          logAppUpdateRendererLifecycle(
            `background download did not start state=${retryResult.state.status}`,
            'warn',
          );
          showToast({
            message: i18nService.t('updateDownloadFailed'),
            tone: ToastTone.Error,
          });
          return;
        }
        showToast(i18nService.t('updateDownloadStartedToast'));
      } catch (error) {
        console.error('[AppUpdate] failed to start update download:', error);
        showToast({
          message: i18nService.t('updateDownloadFailed'),
          tone: ToastTone.Error,
        });
      }
    }
  }, [
    appUpdateState.readyFilePath,
    appUpdateState.status,
    requestInstallReadyUpdate,
    showToast,
    updateInfo,
  ]);

  const handleRetryUpdate = useCallback(async () => {
    await handleConfirmUpdate();
  }, [handleConfirmUpdate]);

  // Continuing from the welcome screen (login or custom model) counts as accepting the agreement.
  const acceptPrivacyAgreement = useCallback(async () => {
    await window.electron.store.set('privacy_agreed', true);
    // Invalidate an earlier timed-out read before committing the user's newer
    // consent so its late response cannot put the welcome gate back on screen.
    invalidateLatestAsyncRequest(privacyGateRequestIdRef);
    setPrivacyAgreed(true);
  }, []);

  // Only a verified account completes browser login. Enter the existing home
  // immediately; gateway/model preparation has its own UI and lifecycle.
  useEffect(() => {
    if (privacyAgreed !== false || (!authUser && !authIsLoggedIn)) return;
    coworkService.clearSession();
    setMainView(MainView.Cowork);
    setIsNewUserOnboardingDismissed(true);
    reportOnboardingAction('login_success_home', {
      source: authGate.isLoginRequired ? 'forced_login_gate' : 'first_run_gate',
    });
    void acceptPrivacyAgreement().catch((error) => {
      console.error('[Onboarding] failed to persist completion after login:', error);
    });
  }, [privacyAgreed, authUser, authIsLoggedIn, authGate.isLoginRequired, acceptPrivacyAgreement]);

  const handleFirstRunGuest = useCallback(async () => {
    await acceptPrivacyAgreement();
    coworkService.clearSession();
    setMainView(MainView.Cowork);
    setIsNewUserOnboardingDismissed(true);
  }, [acceptPrivacyAgreement]);

  const handlePermissionResponse = useCallback(async (result: CoworkPermissionResult) => {
    if (!pendingPermission) return false;
    return coworkService.respondToPermission(pendingPermission.requestId, result);
  }, [pendingPermission]);

  const handleMinimizePermission = useCallback(() => {
    if (!pendingPermission) return;
    setMinimizedPermissionIds((previous) => (
      previous.includes(pendingPermission.requestId)
        ? previous
        : [...previous, pendingPermission.requestId]
    ));
  }, [pendingPermission]);

  const handleRestorePermission = useCallback(() => {
    if (!pendingPermission) return;
    setMinimizedPermissionIds((previous) => (
      previous.filter((requestId) => requestId !== pendingPermission.requestId)
    ));
  }, [pendingPermission]);

  useEffect(() => {
    const activeRequestIds = new Set(pendingPermissions.map((permission) => permission.requestId));
    setMinimizedPermissionIds((previous) => {
      const next = previous.filter((requestId) => activeRequestIds.has(requestId));
      return next.length === previous.length ? previous : next;
    });
  }, [pendingPermissions]);

  const handleCloseSettings = () => {
    setShowSettings(false);
    const config = configService.getConfig();
    apiService.setConfig({
      apiKey: config.api.key,
      baseUrl: config.api.baseUrl,
    });

    if (config.providers) {
      const allModels: {
        id: string;
        name: string;
        provider?: string;
        providerKey?: string;
        providerHost?: string;
        isUnnamedCustomProvider?: boolean;
        openClawProviderId?: string;
        supportsImage?: boolean;
        supportsThinking?: boolean;
        thinkingLevelMap?: ModelThinkingLevelMap;
        thinkingConfig?: ModelThinkingConfig;
        contextWindow?: number;
        maxTokens?: number;
      }[] = [];
      Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
        if (providerConfig.enabled && providerConfig.models) {
          const openClawProviderId = ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);
          const providerHost = extractProviderHost(providerConfig.oauthBaseUrl || providerConfig.baseUrl);
          const unnamedCustomProvider = isUnnamedCustomProvider(providerName, providerConfig);
          providerConfig.models.forEach((model) => {
            const thinkingLevelMap = model.supportsThinking
              ? sanitizeModelThinkingLevelMap(model.thinkingLevelMap)
              : undefined;
            const thinkingConfig = thinkingLevelMap
              ? buildThinkingConfigFromLevelMap(thinkingLevelMap)
              : undefined;
            allModels.push({
              id: model.id,
              name: model.name,
              provider: getProviderDisplayName(providerName, providerConfig),
              providerKey: providerName,
              ...(providerHost ? { providerHost } : {}),
              ...(unnamedCustomProvider ? { isUnnamedCustomProvider: true } : {}),
              openClawProviderId,
              supportsImage: model.supportsImage ?? false,
              ...(model.supportsThinking !== undefined ? { supportsThinking: model.supportsThinking } : {}),
              ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
              ...(thinkingConfig ? { thinkingConfig } : {}),
              ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
              ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
            });
          });
        }
      });
      dispatch(setAvailableModels(allModels));
    }
  };

  const handleStartAiSkinFromSettings = (text: string, kitId: string) => {
    handleCloseSettings();
    openHomeWithKit(kitId, text);
  };

  const isShortcutInputActive = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) return false;
    return activeElement.dataset.shortcutInput === 'true';
  };

  const isTextEditingActive = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) return false;
    if (activeElement.isContentEditable) return true;
    if (activeElement instanceof HTMLTextAreaElement) return true;
    if (activeElement instanceof HTMLSelectElement) return true;
    return activeElement instanceof HTMLInputElement;
  };

  const isCoworkSearchEligibleEditorActive = () => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) return false;
    return Boolean(activeElement.closest([
      '[data-skin-prompt-input="true"]',
      '[data-cowork-conversation-search="true"]',
    ].join(',')));
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isAuthGateRestricted || event.repeat || event.defaultPrevented || showFeedback || isShortcutInputActive()) return;

      const { shortcuts } = configService.getConfig();
      const activeShortcuts = {
        ...defaultConfig.shortcuts,
        ...(shortcuts ?? {}),
      };

      const isTextEditing = isTextEditingActive();
      const matchesAction = (action: ShortcutAction) => {
        const binding = activeShortcuts[action];
        // While typing, only run shortcuts carrying a Cmd/Ctrl modifier so plain keys keep inserting text.
        if (isTextEditing && !isTextEditingSafeShortcut(binding)) return false;
        return matchesShortcut(event, binding);
      };

      if (showSettings) {
        if (matchesAction(ShortcutAction.ShowShortcuts)) {
          event.preventDefault();
          handleShowSettings({ initialTab: 'shortcuts' });
        }
        return;
      }

      if (showUpdateModal || isPermissionModalOpen || isUpdateInteractionBlocked) return;

      if (matchesAction(ShortcutAction.Search)) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent<CoworkTaskSearchRequestEventDetail>(
          CoworkUiEvent.ShortcutSearch,
          { detail: { source: CoworkTaskSearchRequestSource.KeyboardShortcut } },
        ));
        return;
      }

      // Find in the open conversation; anywhere else it falls back to task search.
      if (matchesAction(ShortcutAction.ConversationSearch)) {
        const shortcutTarget = resolveConversationSearchShortcutTarget({
          isCoworkView: mainView === MainView.Cowork,
          hasCurrentSession: Boolean(currentSessionId),
          isTextEditing,
          isCoworkSearchEligibleEditor: isCoworkSearchEligibleEditorActive(),
        });
        if (shortcutTarget === ConversationSearchShortcutTarget.Conversation) {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutConversationSearch));
        } else if (shortcutTarget === ConversationSearchShortcutTarget.History) {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent<CoworkTaskSearchRequestEventDetail>(
            CoworkUiEvent.ShortcutSearch,
            { detail: { source: CoworkTaskSearchRequestSource.KeyboardShortcut } },
          ));
        }
        return;
      }

      if (matchesAction(ShortcutAction.NewChat)) {
        event.preventDefault();
        handleNewChat();
        return;
      }

      if (matchesAction(ShortcutAction.Settings)) {
        event.preventDefault();
        handleShowSettings();
        return;
      }

      if (matchesAction(ShortcutAction.ShowShortcuts)) {
        event.preventDefault();
        handleShowSettings({ initialTab: 'shortcuts' });
        return;
      }

      const settingsTabShortcut = SETTINGS_TAB_SHORTCUT_ACTIONS.find(({ action }) => matchesAction(action));
      if (settingsTabShortcut) {
        event.preventDefault();
        handleShowSettings({ initialTab: settingsTabShortcut.initialTab });
        return;
      }

      if (matchesAction(ShortcutAction.FocusPrompt)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
            detail: { clear: false },
          }));
        }, 0);
        return;
      }

      if (matchesAction(ShortcutAction.StopCurrentTask)) {
        event.preventDefault();
        if (mainView === MainView.Cowork) {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutStopSession));
        } else if (currentSessionId) {
          void coworkService.stopSession(currentSessionId);
        }
        return;
      }

      if (matchesAction(ShortcutAction.ToggleSidebar)) {
        event.preventDefault();
        handleToggleSidebar();
        return;
      }

      if (matchesAction(ShortcutAction.ToggleArtifacts)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutToggleArtifacts));
        }, 0);
        return;
      }

      if (matchesAction(ShortcutAction.PreviousAgent)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSwitchAgent, {
          detail: { direction: CoworkShortcutDirection.Previous },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.NextAgent)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutSwitchAgent, {
          detail: { direction: CoworkShortcutDirection.Next },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.ShowCurrentAgentTasks)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutShowCurrentAgentTasks));
        return;
      }

      if (matchesAction(ShortcutAction.CollapseCurrentAgentTasks)) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutCollapseCurrentAgentTasks));
        return;
      }

      const taskSlotIndex = AGENT_TASK_SLOT_SHORTCUT_ACTIONS.findIndex(action => matchesAction(action));
      if (taskSlotIndex >= 0) {
        event.preventDefault();
        setMainView(MainView.Cowork);
        setIsSidebarCollapsed(false);
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.ShortcutOpenAgentTaskSlot, {
          detail: { slot: taskSlotIndex + 1 },
        }));
        return;
      }

      if (matchesAction(ShortcutAction.OpenCowork)) {
        event.preventDefault();
        handleShowCowork();
        return;
      }

      if (matchesAction(ShortcutAction.OpenScheduledTasks)) {
        event.preventDefault();
        handleShowScheduledTasks();
        return;
      }

      if (matchesAction(ShortcutAction.OpenKits)) {
        event.preventDefault();
        handleShowKits();
        return;
      }

      if (matchesAction(ShortcutAction.OpenSkills)) {
        event.preventDefault();
        handleShowSkills();
        return;
      }

      if (matchesAction(ShortcutAction.OpenMcp)) {
        event.preventDefault();
        handleShowMcp();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
    currentSessionId,
    handleNewChat,
    handleShowCowork,
    handleShowKits,
    handleShowMcp,
    handleShowScheduledTasks,
    handleShowSettings,
    handleShowSkills,
    handleToggleSidebar,
    isAuthGateRestricted,
    isUpdateInteractionBlocked,
    mainView,
    isPermissionModalOpen,
    showFeedback,
    showSettings,
    showUpdateModal,
  ]);

  // Mouse side buttons step back/forward through viewed sessions, as in a browser.
  // This is the Windows counterpart of the swipe for mice; macOS mice report the same buttons.
  useEffect(() => {
    const handleMouseUp = (event: MouseEvent) => {
      const direction = getMouseButtonHistoryDirection(event.button);
      if (!direction) return;
      // The app page has no history of its own to step through.
      event.preventDefault();
      if (
        isAuthGateRestricted
        || mainView !== MainView.Cowork
        || showSettings
        || showFeedback
        || showUpdateModal
        || isPermissionModalOpen
        || isUpdateInteractionBlocked
      ) return;
      void sessionNavigationService.navigate(direction);
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, [isAuthGateRestricted, isPermissionModalOpen, isUpdateInteractionBlocked, mainView, showFeedback, showSettings, showUpdateModal]);

  // Listen for toast events from child components
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string | ToastEventDetail>).detail;
      if (detail) showToast(detail);
    };
    window.addEventListener(APP_SHOW_TOAST_EVENT, handler);
    return () => window.removeEventListener(APP_SHOW_TOAST_EVENT, handler);
  }, [showToast]);

  // Listen for ask-ai events: close settings, open a new chat, and pre-fill its input.
  useEffect(() => {
    const handler = (e: Event) => {
      if (isAuthGateRestricted) return;
      const detail = (e as CustomEvent<string | { text: string; skillId: string }>).detail;
      const text = typeof detail === 'string' ? detail : detail?.text;
      if (typeof text !== 'string' || !text.trim()) {
        console.warn('[AskAI] ignored navigation request because the prompt was empty.');
        return;
      }

      const coworkState = store.getState().cowork;
      const diagnostic = [
        'opening new chat with prefilled prompt;',
        `hadCurrentSession=${Boolean(coworkState.currentSessionId)},`,
        `remoteManaged=${coworkState.remoteManaged},`,
        `promptLength=${text.length}`,
      ].join(' ');
      console.debug(`[AskAI] ${diagnostic}`);
      try {
        window.electron?.log?.fromRenderer?.('debug', 'AskAI', diagnostic);
      } catch {
        // Logging must not block navigation.
      }

      coworkService.clearSession({ restoreAgentSkills: true });
      dispatch(clearSelection());
      dispatch(setDraftCollaborationMode({
        draftKey: '__home__',
        mode: CoworkCollaborationMode.Default,
      }));
      dispatch(setDraftPrompt({ sessionId: '__home__', draft: text }));
      if (typeof detail === 'object' && typeof detail.skillId === 'string') {
        dispatch(setActiveSkillIds([detail.skillId]));
        dispatch(setDraftSkillIds({
          draftKey: '__home__',
          skillIds: [detail.skillId],
          exampleConnectorId: isCliConnectorId(detail.skillId) ? detail.skillId : undefined,
        }));
      }
      dispatch(clearDraftAttachments('__home__'));
      dispatch(clearDraftSelectedTextSnippets('__home__'));
      setShowSettings(false);
      setMainView(MainView.Cowork);
      if (askAiFocusTimerRef.current !== null) {
        window.clearTimeout(askAiFocusTimerRef.current);
      }
      askAiFocusTimerRef.current = window.setTimeout(() => {
        askAiFocusTimerRef.current = null;
        window.dispatchEvent(
          new CustomEvent(CoworkUiEvent.FocusInput, {
            detail: { text },
          }),
        );
      }, 50);
    };
    window.addEventListener('app:ask-ai', handler);
    return () => {
      window.removeEventListener('app:ask-ai', handler);
      if (askAiFocusTimerRef.current !== null) {
        window.clearTimeout(askAiFocusTimerRef.current);
        askAiFocusTimerRef.current = null;
      }
    };
  }, [dispatch, isAuthGateRestricted]);

  useEffect(() => {
    const openComputerUse = () => handleShowSettings({ initialTab: SettingsTabId.Plugins, openComputerUse: true });
    window.addEventListener(OPEN_CUA_SETTINGS, openComputerUse);
    const openBrowserSettings = () => handleShowSettings({ initialTab: 'browserWebAccess' });
    const openImSettings = () => handleShowSettings({ initialTab: SettingsTabId.Im });
    const openMemorySettings = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string }>).detail;
      handleShowSettings({
        initialTab: SettingsTabId.CoworkMemory,
        initialMemoryAgentId: detail?.agentId,
      });
    };
    const openGlobalSkills = () => {
      if (!visibility.allows(MainView.Skills)) return;
      setShowSettings(false);
      setMainView(MainView.Skills);
    };
    window.addEventListener(BrowserPasskeyUiEvent.OpenBrowserSettings, openBrowserSettings);
    window.addEventListener(AgentUiEvent.OpenImSettings, openImSettings);
    window.addEventListener(AgentUiEvent.OpenMemorySettings, openMemorySettings);
    window.addEventListener(AgentUiEvent.OpenGlobalSkills, openGlobalSkills);
    window.addEventListener(AgentUiEvent.OpenSkillsMarketplace, openGlobalSkills);
    return () => {
      window.removeEventListener(OPEN_CUA_SETTINGS, openComputerUse);
      window.removeEventListener(BrowserPasskeyUiEvent.OpenBrowserSettings, openBrowserSettings);
      window.removeEventListener(AgentUiEvent.OpenImSettings, openImSettings);
      window.removeEventListener(AgentUiEvent.OpenMemorySettings, openMemorySettings);
      window.removeEventListener(AgentUiEvent.OpenGlobalSkills, openGlobalSkills);
      window.removeEventListener(AgentUiEvent.OpenSkillsMarketplace, openGlobalSkills);
    };
  }, [handleShowSettings, visibility]);

  useEffect(() => {
    const openFeedback = () => setShowFeedback(true);
    window.addEventListener(FeedbackUiEvent.Open, openFeedback);
    return () => window.removeEventListener(FeedbackUiEvent.Open, openFeedback);
  }, []);

  // 监听托盘菜单、桌面悬浮球打开设置的 IPC 事件
  useEffect(() => {
    const unsubscribe = window.electron.ipcRenderer.on(AppIpcChannel.OpenSettings, (request?: OpenSettingsRequest) => {
      if (isAuthGateRestricted) return;
      const tab = request?.tab;
      handleShowSettings(tab && Object.values(OpenSettingsTab).includes(tab) ? { initialTab: tab } : undefined);
    });
    return unsubscribe;
  }, [handleShowSettings, isAuthGateRestricted]);

  useEffect(() => {
    const companion = window.electron.desktopCompanion;
    if (!isInitialized || isAuthGateRestricted || !companion?.consumeMainPage) return;
    const openRequestedPage = () => {
      void companion.consumeMainPage().then(page => {
        if (page === DesktopCompanionMainPage.Kits || page === DesktopCompanionMainPage.Skills) {
          const view = page === DesktopCompanionMainPage.Kits ? MainView.Kits : MainView.Skills;
          if (!visibility.allows(view)) return;
          setShowSettings(false);
          setMainView(view);
        }
      }).catch(error => console.error('[DesktopCompanion] failed to open the requested page', error));
    };
    const unsubscribe = companion.onMainPageRequested(openRequestedPage);
    openRequestedPage();
    return unsubscribe;
  }, [isAuthGateRestricted, isInitialized, visibility]);

  // 监听托盘菜单新建任务的 IPC 事件
  useEffect(() => {
    const unsubscribe = window.electron.ipcRenderer.on('app:newTask', () => {
      if (isAuthGateRestricted) return;
      handleNewChat();
    });
    return unsubscribe;
  }, [handleNewChat, isAuthGateRestricted]);

  useEffect(() => {
    const unsubscribe = window.electron.cowork.onOpenSessionFromNotification?.(({ sessionId }) => {
      if (isAuthGateRestricted) return;
      setShowSettings(false);
      setMainView(MainView.Cowork);
      void coworkService.loadSession(sessionId);
    });
    void window.electron.cowork.notifyOpenSessionFromNotificationReady?.();
    return unsubscribe;
  }, [isAuthGateRestricted]);

  // macOS Finder "Open With" and Dock drops: start a new task with the items
  // attached, keeping whatever the home draft already holds.
  useEffect(() => {
    const openWith = window.electron.openWith;
    // A dev renderer can hot-reload ahead of an older preload.
    if (!isInitialized || isAuthGateRestricted || !openWith) return;
    const attachOpenWithPaths = async () => {
      try {
        const paths = await openWith.consumePaths();
        if (paths.length === 0) return;
        const attachments = await resolveOpenWithAttachments(
          paths,
          filePath => window.electron.dialog.statFile(filePath),
        );
        if (attachments.length === 0) {
          console.warn('[OpenWith] none of the opened items could be read.');
          return;
        }
        coworkService.clearSession({ restoreAgentSkills: true });
        dispatch(clearSelection());
        setShowSettings(false);
        setMainView('cowork');
        attachments.forEach(attachment => {
          dispatch(addDraftAttachment({ draftKey: '__home__', attachment }));
        });
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, { detail: { clear: false } }));
        }, 0);
      } catch (error) {
        console.error('[OpenWith] failed to attach opened items:', error);
      }
    };
    const unsubscribe = openWith.onPathsAvailable(() => {
      void attachOpenWithPaths();
    });
    void attachOpenWithPaths();
    return unsubscribe;
  }, [dispatch, isAuthGateRestricted, isInitialized]);

  // Tell the main process which session is currently visible so desktop
  // notifications for that session can be suppressed and cleared.
  useEffect(() => {
    const visibleSessionId = mainView === MainView.Cowork && !showSettings
      ? getPersistedCoworkSessionId(currentSessionId)
      : null;
    void window.electron.cowork.setActiveSession?.(visibleSessionId)?.catch?.((error: unknown) => {
      console.debug('[App] failed to report active session:', error);
    });
  }, [mainView, showSettings, currentSessionId]);

  useEffect(() => {
    if (!isInitialized) return;

    // Enterprise mode: completely skip update detection
    if (enterpriseConfig?.disableUpdate) return;

    let cancelled = false;
    let lastCheckTime = 0;

    const maybeCheck = async (reason: 'startup' | 'heartbeat' | 'visibility' | 'online') => {
      if (cancelled) return;
      const now = Date.now();
      if (lastCheckTime > 0 && now - lastCheckTime < APP_UPDATE_POLL_INTERVAL_MS) return;
      // 离线时不发起注定失败的检查（休眠唤醒后网络栈尚未恢复的窗口会返回
      // ERR_NETWORK_IO_SUSPENDED），等 'online' 事件再补查。
      if (!navigator.onLine) {
        console.log(`[App] auto update check skipped while offline, reason=${reason}`);
        return;
      }
      lastCheckTime = now;
      console.log(`[App] auto update check triggered, reason=${reason}, at=${new Date(now).toISOString()}`);
      const ok = await runUpdateCheck();
      // 失败的检查不占用 2 小时轮询窗口：释放门槛让 30 分钟心跳、
      // 窗口重新可见或网络恢复时能尽快重试。
      if (!ok && !cancelled && lastCheckTime === now) {
        lastCheckTime = 0;
      }
    };

    // 启动后错峰检查更新，避免缓存安装包的 SHA-256 校验与首屏和引擎冷启动争抢 CPU/磁盘
    const startupTimer = window.setTimeout(() => {
      if (!cancelled) {
        void maybeCheck('startup');
      }
    }, APP_UPDATE_STARTUP_DELAY_MS);

    // 心跳：每 30 分钟检测是否距上次检查已超过 2 小时
    const timer = window.setInterval(() => {
      void maybeCheck('heartbeat');
    }, APP_UPDATE_HEARTBEAT_INTERVAL_MS);

    // 窗口恢复可见时检测（覆盖休眠唤醒场景）
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void maybeCheck('visibility');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // 网络恢复时补一次检查（唤醒场景下网络恢复晚于窗口可见，
    // 离线跳过的那次检查在这里补上）
    const handleOnline = () => {
      void maybeCheck('online');
    };
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [isInitialized, runUpdateCheck, enterpriseConfig]);

  // 根据场景选择使用哪个权限组件。最小化时保持组件挂载（仅视觉隐藏），
  // 避免重新展开后丢失用户已选择/已输入的内容；key 按 requestId 隔离不同请求的状态。
  const permissionModal = useMemo(() => {
    if (!pendingPermission) return null;

    if (pendingPermission.toolName === OpenClawQuestion.ToolName) {
      return (
        <CoworkNativeQuestionModal
          key={pendingPermission.requestId}
          permission={pendingPermission}
          onRespond={handlePermissionResponse}
          onMinimize={handleMinimizePermission}
          hidden={isPendingPermissionMinimized}
        />
      );
    }

    // 检查是否为 AskUserQuestion 且有多个问题 -> 使用向导式组件
    const isQuestionTool = pendingPermission.toolName === 'AskUserQuestion';
    if (isQuestionTool && pendingPermission.toolInput) {
      const rawQuestions = (pendingPermission.toolInput as Record<string, unknown>).questions;
      const hasMultipleQuestions = Array.isArray(rawQuestions) && rawQuestions.length > 1;

      if (hasMultipleQuestions) {
        return (
          <CoworkQuestionWizard
            key={pendingPermission.requestId}
            permission={pendingPermission}
            onRespond={handlePermissionResponse}
            onMinimize={handleMinimizePermission}
            hidden={isPendingPermissionMinimized}
          />
        );
      }
    }

    // 其他情况使用原有的权限模态框
    return (
      <CoworkPermissionModal
        key={pendingPermission.requestId}
        permission={pendingPermission}
        onRespond={handlePermissionResponse}
        onMinimize={handleMinimizePermission}
        hidden={isPendingPermissionMinimized}
      />
    );
  }, [pendingPermission, handlePermissionResponse, handleMinimizePermission, isPendingPermissionMinimized]);

  // The post-restart notes wait for the launch ad check and any other blocking
  // surface so they never stack on top of another dialog.
  const isWhatsNewVisible = whatsNewInfo !== null
    && privacyAgreed === true
    && !isLaunchAdBlocking
    && !showSettings
    && !showFeedback
    && !showUpdateModal
    && !showUpdateInstallConfirm
    && !isPermissionModalOpen
    && !isUpdateInteractionBlocked
    && !shouldShowNewUserOnboarding
    && !isAuthGateRestricted;
  const isOverlayActive = showSettings
    || showFeedback
    || showUpdateModal
    || showUpdateInstallConfirm
    || isPermissionModalOpen
    || isUpdateInteractionBlocked
    || shouldShowNewUserOnboarding
    || isAuthGateRestricted
    || isWhatsNewVisible;
  const legacySummarySnapshot = useSyncExternalStore(
    ownershipBatchService.subscribeSummary,
    ownershipBatchService.getSummarySnapshot,
    ownershipBatchService.getSummarySnapshot,
  );
  const autoPromptedLegacyKeyRef = useRef<string | null>(null);
  useEffect(() => ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? ownershipBatchService.start() : undefined, []);

  useEffect(() => {
    if (pendingRemoteControl === null || isOverlayActive || isLaunchAdBlocking || sidebarBatchMode || !isInitialized) return;
    if (pendingRemoteControl === accountGeneration) {
      setIsSidebarCollapsed(false);
      setRemoteControlGeneration(accountGeneration);
    }
    setPendingRemoteControl(null);
  }, [pendingRemoteControl, accountGeneration, isOverlayActive, isLaunchAdBlocking, sidebarBatchMode, isInitialized]);

  useEffect(() => {
    const summary = legacySummarySnapshot.summary;
    if (
      privacyAgreed !== true
      || isOverlayActive
      || isLaunchAdBlocking
      || sidebarBatchMode
      || !isInitialized
      || !summary?.shouldPrompt
      || !summary.account
    ) {
      return;
    }
    const promptKey = `${summary.account.partition}:${summary.accountGeneration}`;
    if (autoPromptedLegacyKeyRef.current === promptKey) return;
    if (ownershipService.getSnapshot() || ownershipBatchService.getPanelSnapshot()) return;
    autoPromptedLegacyKeyRef.current = promptKey;
    const initialSelection = resolveDefaultBatchScope(summary);
    void ownershipBatchService.openBatch({
      mode: LegacyBatchModalMode.AutoPrompt,
      scope: initialSelection.scope,
      customizing: initialSelection.customizing,
    });
  }, [
    privacyAgreed,
    isOverlayActive,
    isLaunchAdBlocking,
    sidebarBatchMode,
    isInitialized,
    legacySummarySnapshot.summary,
  ]);

  // Downloads stay silent: the badge and sidebar card only appear once the
  // installer is ready or the update needs the user's attention.
  const shouldShowUpdateNotice = shouldShowAppUpdateNotice(appUpdateState);
  const updateBadge = shouldShowUpdateNotice ? (
    <AppUpdateBadge
      updateState={appUpdateState}
      onClick={handleOpenUpdateModal}
    />
  ) : null;
  const updateCard = shouldShowUpdateNotice ? (
    <AppUpdateCard
      updateState={appUpdateState}
      onUpdate={handleConfirmUpdate}
      onShowDetails={handleOpenUpdateModal}
      onExpandedChange={setIsUpdateCardExpanded}
    />
  ) : null;
  const canUseWindowsTopBarActions = isInitialized
    && !initError
    && !isUpdateInteractionBlocked
    && !isAuthGateRestricted;
  const canUseWindowsCollapsedTopBarActions = canUseWindowsTopBarActions && isSidebarCollapsed;
  const collapsedHeaderUpdateBadge = isSidebarCollapsed && !isWindows ? updateBadge : null;
  const windowsStandaloneTitleBar = isWindows ? (
    <WindowsAppTitleBar
      isOverlayActive={isOverlayActive}
      isSidebarCollapsed={isSidebarCollapsed}
      sidebarWidth={sidebarWidth}
      sidebarColumnVisible={isInitialized && !initError && !isSidebarCollapsed && !isAuthGateRestricted}
      onToggleSidebar={canUseWindowsTopBarActions ? handleToggleSidebar : undefined}
      onSearch={canUseWindowsTopBarActions && !isSidebarCollapsed
        ? handleOpenTaskSearch
        : undefined}
      onNewChat={canUseWindowsCollapsedTopBarActions ? handleNewChat : undefined}
      sidebarToggleLabel={isSidebarCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
      searchLabel={i18nService.t('search')}
      newChatLabel={i18nService.t('newChat')}
      updateBadge={canUseWindowsCollapsedTopBarActions ? updateBadge : null}
    />
  ) : null;

  if (!isInitialized || isForcedLoginLoading) {
    // Matches index.html's static two-plane boot shell so startup transitions
    // directly into the main workspace or forced-login gate with no flash.
    return (
      <div className="h-screen overflow-hidden flex flex-col bg-[var(--lobster-sidebar-bg)]">
        {windowsStandaloneTitleBar}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {!isSidebarCollapsed && (
            <div
              className="shrink-0 border-r border-border/80 bg-[var(--lobster-sidebar-bg)]"
              style={{ width: sidebarWidth }}
            />
          )}
          <div className="flex-1 min-w-0 bg-background" />
        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {windowsStandaloneTitleBar}
        <div className="flex-1 flex flex-col items-center justify-center bg-background">
          <div className="flex flex-col items-center space-y-6 max-w-md px-6">
            <div className="w-16 h-16 rounded-full bg-red-500 flex items-center justify-center shadow-lg">
              <ChatBubbleLeftRightIcon className="h-8 w-8 text-white" />
            </div>
            <div className="text-foreground text-xl font-medium text-center">{initError}</div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={handleInitRetry}
                className="px-6 py-2.5 bg-action hover:bg-action-hover text-action-foreground rounded-xl transition-colors text-sm font-medium"
              >
                {i18nService.t('retry')}
              </button>
              <button
                onClick={() => window.electron.appInfo.relaunch()}
                className="px-6 py-2.5 border border-border text-foreground hover:bg-surface-raised rounded-xl transition-colors text-sm font-medium"
              >
                {i18nService.t('restartApp')}
              </button>
              {enterpriseConfigLoaded && privacyAgreed === true && (!authGate.isLoginRequired || authIsLoggedIn) && (
                <button
                  onClick={() => handleShowSettings()}
                  className="px-6 py-2.5 border border-border text-foreground hover:bg-surface-raised rounded-xl transition-colors text-sm font-medium"
                >
                  {i18nService.t('openSettings')}
                </button>
              )}
            </div>
          </div>
          {showSettings && (
            <SkinProvider>
              <Settings
                onShowLogin={handleShowLogin}
                onClose={handleCloseSettings}
                initialTab={settingsOptions.initialTab} openComputerUse={settingsOptions.openComputerUse}
                initialMemoryAgentId={settingsOptions.initialMemoryAgentId}
                initialTabRequestId={settingsOptions.requestId}
                notice={settingsOptions.notice}
                onUpdateFound={handleUpdateFound}
                enterpriseConfig={settingsConfig}
              />
            </SkinProvider>
          )}
        </div>
      </div>
    );
  }

  if (isForcedLoginBlocked) {
    return (
      <div className="h-screen overflow-hidden flex flex-col bg-background">
        <ToastStack
          toasts={toasts}
          closeLabel={i18nService.t('close')}
          onDismiss={dismissToast}
          onPause={pauseToast}
          onResume={resumeToast}
        />
        {windowsStandaloneTitleBar}
        <div
          className="relative flex flex-1 min-h-0 overflow-hidden"
          aria-busy={isUpdateInteractionBlocked}
        >
          {isUpdateInteractionBlocked ? (
            <AppUpdateInteractionOverlay>
              <AppUpdateBlockingPanel updateState={appUpdateState} />
            </AppUpdateInteractionOverlay>
          ) : (
            <FirstRunLoginIntroduction
              forced
              gateReason={authGate.reason}
            />
          )}
        </div>
        {showUpdateModal && updateInfo && (
          <AppUpdateModal
            updateState={appUpdateState}
            currentVersion={currentAppVersion}
            onCancel={() => {
              if (appUpdateState.status !== AppUpdateStatus.Installing) {
                setShowUpdateModal(false);
              }
            }}
            onConfirm={handleConfirmUpdate}
            onRetry={handleRetryUpdate}
          />
        )}
        {showUpdateInstallConfirm && (
          <AppUpdateInstallConfirmDialog
            onCancel={() => setShowUpdateInstallConfirm(false)}
            onConfirm={() => void installReadyUpdate()}
          />
        )}
      </div>
    );
  }

  return (
    <SkinProvider>
      <SkinPresentationScope
        enabled
        className="h-screen overflow-hidden flex flex-col bg-[var(--lobster-sidebar-bg)]"
      >
      <ToastStack
        toasts={toasts}
        closeLabel={i18nService.t('close')}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />
      {ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC && <>
        <OwnershipHost onOpenTask={handleOpenOwnershipTask} />
        <LegacyHistorySyncModal onOpenTask={handleOpenLegacyTask} />
      </>}
      <LaunchAdModal
        enabled={privacyAgreed === true && !isOverlayActive}
        onBlockingChange={setIsLaunchAdBlocking}
      />
      <StartupCreditCampaign
        enabled={privacyAgreed === true && !isEnterpriseAccount}
        deferred={isLaunchAdBlocking}
      />
      <DailyCheckInCelebrationHost />
      {windowsStandaloneTitleBar}
      <div
        className="relative flex flex-1 min-h-0 overflow-hidden"
        aria-busy={isUpdateInteractionBlocked}
      >
        <Sidebar
          onShowLogin={handleShowLogin}
          onShowSettings={handleShowSettings}
          visibility={visibility}
          hideDeviceManagement={settingsConfig.ui['settings.remoteDevices'] === 'hide'}
          remoteControlOpen={remoteControlGeneration === accountGeneration}
          onRemoteControlOpenChange={handleRemoteControlOpen}
          onBatchModeChange={setSidebarBatchMode}
          remoteControlBlocked={isOverlayActive || isLaunchAdBlocking}
          activeView={mainView}
          onShowCowork={handleShowCowork}
          onShowScheduledTasks={handleShowScheduledTasks}
          onShowKits={handleShowKits}
          onShowSkills={handleShowSkills}
          onShowConnectors={handleShowMcp}
          onShowExperts={handleShowExperts}
          onShowLibrary={handleShowLibrary}
          activePluginPanelKey={activePluginPanel ? getDshPluginPanelKey(activePluginPanel) : null}
          onSelectPluginPanel={handleSelectPluginPanel}
          onNewChat={handleNewChat}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={handleToggleSidebar}
          taskFilter={taskFilter}
          onTaskFilterChange={handleTaskFilterChange}
          onWidthChange={setSidebarWidth}
          updateNotice={!isSidebarCollapsed && !isUpdateInteractionBlocked ? updateCard : null}
          hideAdBanner={isUpdateCardExpanded}
          adExposureBlocked={privacyAgreed !== true || isOverlayActive || isLaunchAdBlocking}
          hideLogin={enterpriseConfig?.ui?.login === 'hide'}
        />
        <div className="flex-1 min-w-0">
          {/* The main area meets the sidebar edge to edge (no inset card
              border or corner), so the gray sidebar and white canvas read as
              two flat planes. */}
          <div
            data-skin-cowork-frame={mainView === MainView.Cowork ? 'true' : undefined}
            data-skin-management-frame={mainView !== MainView.Cowork ? 'true' : undefined}
            className="relative h-full min-h-0 bg-background overflow-hidden"
          >
            {mainView !== MainView.Cowork && (
              <SkinBackdrop variant={SkinBackdropVariant.Management} />
            )}
            {mainView === MainView.Skills || mainView === MainView.Connectors || mainView === MainView.Kits ? (
              <SkillsAndConnectorsView
                sections={visibility.sections}
                onReturnToTask={handleOpenOwnershipTask}
                activeSection={mainView === MainView.Connectors ? SkillsConnectorsSection.Connectors : mainView === MainView.Kits ? SkillsConnectorsSection.Kits : SkillsConnectorsSection.Skills}
                onSectionChange={handleSkillsConnectorsSectionChange}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
                onCreateSkillByChat={handleCreateSkillByChat}
                onUseSkill={handleSkillUse}
                onTryAsking={handleKitTryAsking}
                onUseKit={handleKitUse}
                updateBadge={collapsedHeaderUpdateBadge}
                skillsReadOnly={enterpriseConfig?.ui?.skills === 'readonly'}
              />
            ) : mainView === MainView.ScheduledTasks ? (
              <ScheduledTasksView
                key={accountGeneration}
                navigation={runTarget?.generation === accountGeneration ? runTarget : undefined}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
                updateBadge={collapsedHeaderUpdateBadge}
              />
            ) : ENABLE_EXPERT_PLAZA_UI && mainView === MainView.Experts ? (
              <ExpertPlazaView
                initialRequest={expertRequest}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
                updateBadge={collapsedHeaderUpdateBadge}
                onSummon={handleExpertSummon}
              />
            ) : mainView === MainView.Library ? (
              <LibraryView
                isAuthenticated={Boolean(authUser)}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onOpenSession={handleOpenLibrarySession}
                sitesHidden={enterpriseConfig?.ui?.sites === 'hide'}
                sitesReadOnly={enterpriseConfig?.ui?.sites === 'readonly'}
                updateBadge={collapsedHeaderUpdateBadge}
                requestedSource={libraryNavigationRequest.source}
                navigationRequestId={libraryNavigationRequest.requestId}
              />
            ) : mainView === MainView.PluginPanel && activePluginPanel ? (
              <DshEmbeddedPluginView
                key={accountGeneration}
                plugin={activePluginPanel}
                onDraft={workbench.enabled && canReceiveDraft ? handlePluginDraft : undefined}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
                onManagePlugins={settingsConfig.ui['settings.plugins'] === 'hide'
                  ? undefined : () => handleShowSettings({ initialTab: SettingsTabId.Plugins })}
                updateBadge={collapsedHeaderUpdateBadge}
              />
            ) : (
              <CoworkView
                onShowSkills={handleShowSkills}
                onShowKits={handleShowKits}
                isSidebarCollapsed={isSidebarCollapsed}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
                updateBadge={collapsedHeaderUpdateBadge}
                minimizedPermission={isPendingPermissionMinimized ? pendingPermission : null}
                onRestorePermission={handleRestorePermission}
                renderWorkbench={!dshHostService.nativeChat && workbench.enabled && !isOverlayActive && !isLaunchAdBlocking
                  && !sidebarBatchMode && remoteControlGeneration !== accountGeneration
                  ? onCategory => (
                    <React.Suspense fallback={null}>
                      <WorkbenchPreview key={accountGeneration} currentSessionId={currentSessionId ?? undefined}
                        onCategory={onCategory} onSettings={() => handleShowSettings()}
                        onToggleSidebar={handleToggleSidebar} onNewTask={handleNewChat} onSearch={handleOpenTaskSearch} />
                    </React.Suspense>
                  ) : undefined}
                onRespondToPermission={handlePermissionResponse}
              />
            )}
          </div>
        </div>
        {isUpdateInteractionBlocked && (
          <AppUpdateInteractionOverlay>
            <AppUpdateBlockingPanel updateState={appUpdateState} />
          </AppUpdateInteractionOverlay>
        )}
        {shouldShowNewUserOnboarding && (
          <FirstRunLoginIntroduction onContinueAsGuest={handleFirstRunGuest} />
        )}
      </div>

      <EngineSoftNoticeBar
        suspended={showSettings || showFeedback || showUpdateModal || showUpdateInstallConfirm || isPermissionModalOpen || isAuthGateRestricted || isWhatsNewVisible}
      />

      <MigrationReportModal />

      {/* 设置窗口显示在所有主内容之上，但不影响主界面的交互 */}
      {showSettings && (
        <Settings
          onShowLogin={handleShowLogin}
          onClose={handleCloseSettings}
          onStartAiSkin={handleStartAiSkinFromSettings}
          initialTab={settingsOptions.initialTab} openComputerUse={settingsOptions.openComputerUse}
          initialMemoryAgentId={settingsOptions.initialMemoryAgentId}
          initialTabRequestId={settingsOptions.requestId}
          notice={settingsOptions.notice}
          onUpdateFound={handleUpdateFound}
          enterpriseConfig={settingsConfig}
        />
      )}
      {showFeedback && <FeedbackDialog onClose={() => setShowFeedback(false)} />}
      {showUpdateModal && updateInfo && (
        <AppUpdateModal
          updateState={appUpdateState}
          currentVersion={currentAppVersion}
          onCancel={() => {
            if (appUpdateState.status !== AppUpdateStatus.Installing) {
              setShowUpdateModal(false);
            }
          }}
          onConfirm={handleConfirmUpdate}
          onRetry={handleRetryUpdate}
        />
      )}
      {showUpdateInstallConfirm && (
        <AppUpdateInstallConfirmDialog
          onCancel={() => setShowUpdateInstallConfirm(false)}
          onConfirm={() => void installReadyUpdate()}
        />
      )}
      {isWhatsNewVisible && whatsNewInfo && (
        <AppUpdateWhatsNewDialog
          updateInfo={whatsNewInfo}
          onClose={() => setWhatsNewInfo(null)}
        />
      )}
      {permissionModal}
      </SkinPresentationScope>
    </SkinProvider>
  );
};

export default App;
