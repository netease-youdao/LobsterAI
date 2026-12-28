import {
  ArrowPathIcon,
  ArrowsUpDownIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUturnLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  InformationCircleIcon,
  MagnifyingGlassIcon,
  MapPinIcon,
  PlusIcon,
  PuzzlePieceIcon,
  ShieldCheckIcon,
  Squares2X2Icon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { coworkService } from '@/services/cowork';
import {
  DEFAULT_DSH_AGENT_PRESET_SETTINGS,
  dispatchOpenEmbeddedPlugin,
  DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT,
  DSH_PLUGIN_ORDER_CHANGED_EVENT,
  type DshAgentPresetSettings,
  dshHostService,
  type DshHostStatusSnapshot,
  type DshPluginEntry,
  type DshPluginMutationResult,
  type DshPluginOrderChangedDetail,
  type DshPluginUpdateOutcome,
  type DshPluginVersionList,
  getDshPluginRestartRequired,
  loadDismissedDshRecoveryId,
  loadDshAgentPresetSettings,
  loadDshPluginOrder,
  saveDismissedDshRecoveryId,
  saveDshPluginOrder,
  subscribeDshPluginRestartRequired,
} from '@/services/dshHost';
import {
  hasActiveSessionExtensionOverrides,
  loadDshSessionExtensionSettings,
  subscribeDshSessionExtensionSettings,
} from '@/services/dshSessionExtensions';
import { i18nService } from '@/services/i18n';
import { resolveOpenClawRepairError } from '@/services/openclawRepair';

import { DshPluginHealth, DshPluginSurface } from '../../../shared/dshEngine/hostConstants';
import {
  isAutomaticBaseMode,
  type PluginRecoveryStatus,
  RecoveryAction,
  RecoveryError,
  RecoveryPhase,
} from '../../../shared/dshEngine/pluginRecovery';
import { type CardOverflowMenuItem } from '../common/CardOverflowMenu';
import ManagementSearchHeader from '../common/ManagementSearchHeader';
import Modal from '../common/Modal';
import { isDismissEscapeEvent } from '../common/modalEscape';
import AgentPresetIcon from '../icons/AgentPresetIcon';
import {
  SETTINGS_DESCRIPTION_TEXT,
  SETTINGS_ITEM_TITLE_TEXT,
} from '../settings/settingsTypography';
import { BuiltinComputerUseCard, useComputerUse } from './BuiltinComputerUseCard';
import { DshAdvancedRuntimeModeModal } from './DshAdvancedRuntimeModeModal';
import { DshPluginDetailModal } from './DshPluginDetailModal';
import {
  BackgroundInstallOutcome,
  DshPluginInstallModal,
} from './DshPluginInstallModal';
import { DshPluginSidebarOrderModal } from './DshPluginSidebarOrderModal';
import {
  DshPluginUpdateModal,
  type DshPluginUpdateTarget,
} from './DshPluginUpdateModal';
import { DshSessionExtensionsModal } from './DshSessionExtensionsModal';
import { PluginCard } from './PluginCard';
import {
  type ConfirmableRecoveryAction,
  PluginProfileRecoveryBanner,
  PluginRecoveryBanner,
  PluginRecoveryConfirmModal,
} from './PluginRecoveryPanel';
import {
  isPluginPendingRestart,
  MenuHostStatusTone,
  resolveMenuHostStatus,
  resolvePluginRecoveryBanner,
  resolveRecoveryPluginTitle,
  shouldShowPluginRollback,
  shouldShowProfileBackupAction,
  shouldShowSafeModeAction,
} from './pluginRecoveryViewModel';
import {
  BatchUpdateCheckSummaryTone,
  dropStaleVersionChecks,
  getPluginRecommendedVersion,
  getPluginVersionCheckRegistry,
  isRegistryUpdatablePlugin,
  type PluginVersionCheckState,
  summarizeBatchUpdateCheck,
} from './pluginUpdateViewModel';
import {
  applySidebarPanelSuborder,
  canOpenEmbeddedPluginPanel,
  canOpenInFullDshView,
  formatPluginVersion,
  getSidebarOrderablePlugins,
  hasEmbeddablePluginPanel,
  hasPluginIssue,
  hasSessionExtension,
  isHostPhaseHealthy,
  matchesPluginSearch,
  MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
  partitionPlugins,
  pinPluginToSidebarOrder,
  PluginListFilter,
  resolveMutationErrorMessage,
  resolvePluginCardStatus,
  resolvePluginDisplayDescription,
  resolvePluginDisplayTitle,
  resolveSidebarPluginPlacement,
  SIDEBAR_SEARCH_THRESHOLD,
  sidebarPanelCount,
  SidebarPluginPlacement,
  sortPluginsByDisplayOrder,
} from './pluginViewModel';
import { WorkbenchOfficeSettings } from './WorkbenchPreview';

const NOTICE_AUTO_DISMISS_MS = 3500;
const HIGHLIGHT_DURATION_MS = 3500;

export const DshPluginEcosystemView: React.FC<{ openComputerUse?: boolean }> = ({ openComputerUse }) => {
  const t = (key: string) => i18nService.t(key);
  const language = i18nService.getLanguage() === 'en' ? 'en' : 'zh';

  const [status, setStatus] = useState<DshHostStatusSnapshot | null>(null);
  const [recovery, setRecovery] = useState<PluginRecoveryStatus>({ safe: false });
  const [dismissedRecoveryKey, setDismissedRecoveryKey] = useState<string | null | undefined>(undefined);
  const [confirmRecoveryAction, setConfirmRecoveryAction] = useState<ConfirmableRecoveryAction | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [profileRepairing, setProfileRepairing] = useState(false);
  const [plugins, setPlugins] = useState<DshPluginEntry[]>([]);
  const [pluginOrder, setPluginOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [restartRequired, setRestartRequired] = useState(() => getDshPluginRestartRequired());
  const [busyPlugin, setBusyPlugin] = useState<string | null>(null);

  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [installTaskActive, setInstallTaskActive] = useState(false);
  const [highlightedPlugin, setHighlightedPlugin] = useState<string | null>(null);
  const [selectedPluginName, setSelectedPluginName] = useState<string | null>(null);
  const [sidebarOrderModalOpen, setSidebarOrderModalOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<DshPluginEntry | null>(null);
  const [updateTarget, setUpdateTarget] = useState<DshPluginUpdateTarget | null>(null);
  const [versionChecks, setVersionChecks] = useState<Record<string, PluginVersionCheckState>>({});
  const [checkingAllUpdates, setCheckingAllUpdates] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<PluginListFilter>(PluginListFilter.All);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [runtimeModeModalOpen, setRuntimeModeModalOpen] = useState(false);
  const [runtimeModeEnabled, setRuntimeModeEnabled] = useState(DEFAULT_DSH_AGENT_PRESET_SETTINGS.enabled);
  const [sessionExtensionsModalOpen, setSessionExtensionsModalOpen] = useState(false);
  const [sessionExtensionsActive, setSessionExtensionsActive] = useState(false);
  const [coreExpanded, setCoreExpanded] = useState(false);

  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const moreMenuRef = useRef<HTMLDivElement>(null);
  const versionChecksRef = useRef(versionChecks);
  versionChecksRef.current = versionChecks;
  const updateTargetRef = useRef(updateTarget);
  updateTargetRef.current = updateTarget;
  const mountedRef = useRef(true);
  const verifyRestoreSeqRef = useRef(0);
  const latestRecoveryRef = useRef<PluginRecoveryStatus>({ safe: false });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void loadDshAgentPresetSettings().then((loaded) => {
      if (active) setRuntimeModeEnabled(loaded.enabled);
    });
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent<DshAgentPresetSettings>).detail;
      if (active && detail) setRuntimeModeEnabled(detail.enabled);
    };
    window.addEventListener(DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => {
      active = false;
      window.removeEventListener(DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void loadDshSessionExtensionSettings().then((loaded) => {
      if (active) setSessionExtensionsActive(hasActiveSessionExtensionOverrides(loaded));
    });
    const unsubscribe = subscribeDshSessionExtensionSettings((next) => {
      if (active) setSessionExtensionsActive(hasActiveSessionExtensionOverrides(next));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    setRestartRequired(getDshPluginRestartRequired());
    return subscribeDshPluginRestartRequired(setRestartRequired);
  }, []);

  const refresh = useCallback(async (): Promise<DshPluginEntry[]> => {
    const verifySeq = ++verifyRestoreSeqRef.current;
    try {
      const [nextStatus, pluginRes, recoveryStatus, dismissedId] = await Promise.all([
        dshHostService.getStatus(),
        dshHostService.listPlugins(),
        dshHostService.pluginRecovery(RecoveryAction.Status),
        loadDismissedDshRecoveryId(),
      ]);
      if (!mountedRef.current || verifyRestoreSeqRef.current !== verifySeq) return [];
      const nextPlugins = pluginRes.plugins ?? [];
      setStatus(nextStatus);
      latestRecoveryRef.current = recoveryStatus;
      setRecovery(recoveryStatus);
      setDismissedRecoveryKey(dismissedId);
      setPlugins(nextPlugins);
      setVersionChecks((prev) => dropStaleVersionChecks(nextPlugins, prev));
      if (
        recoveryStatus.phase === RecoveryPhase.Applied
        && !recoveryStatus.safe
        && !recoveryStatus.error
        && recoveryStatus.canRestore !== false
      ) {
        void dshHostService
          .pluginRecovery(RecoveryAction.VerifyRestore)
          .then((verified) => {
            if (!mountedRef.current || verifyRestoreSeqRef.current !== verifySeq) return;
            setRecovery((prev) => (
              prev.id === verified.id && prev.phase === RecoveryPhase.Applied && !prev.safe && !prev.error
                ? { ...prev, canRestore: verified.canRestore === true }
                : prev
            ));
          })
          .catch(() => {
            if (!mountedRef.current || verifyRestoreSeqRef.current !== verifySeq) return;
            setRecovery((prev) => (
              prev.phase === RecoveryPhase.Applied ? { ...prev, canRestore: false } : prev
            ));
          });
      }
      return nextPlugins;
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      }
      return [];
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let active = true;
    void loadDshPluginOrder().then((order) => {
      if (active) setPluginOrder(order);
    });
    const handleOrderChanged = (event: Event) => {
      const detail = (event as CustomEvent<DshPluginOrderChangedDetail>).detail;
      if (detail?.order) {
        setPluginOrder(detail.order);
      }
    };
    window.addEventListener(DSH_PLUGIN_ORDER_CHANGED_EVENT, handleOrderChanged);
    return () => {
      active = false;
      window.removeEventListener(DSH_PLUGIN_ORDER_CHANGED_EVENT, handleOrderChanged);
    };
  }, []);

  // Sync plugin list when changed externally (e.g. built-in CLI or DSH Web view).
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = dshHostService.onPluginsChanged(() => {
      if (updateTargetRef.current !== null) return;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (mountedRef.current && updateTargetRef.current === null) {
          void refresh();
        }
      }, 250);
    });
    return () => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [refresh]);

  useEffect(() => {
    if (!moreMenuOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isDismissEscapeEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setMoreMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!highlightedPlugin) return undefined;
    const timer = setTimeout(() => {
      setHighlightedPlugin(null);
    }, HIGHLIGHT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [highlightedPlugin]);

  useEffect(() => {
    if (!noticeMessage) return undefined;
    const timer = setTimeout(() => {
      setNoticeMessage(null);
    }, NOTICE_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [noticeMessage]);

  const { userPlugins: rawUserPlugins, coreComponents } = useMemo(
    () => partitionPlugins(plugins),
    [plugins],
  );
  const userPlugins = useMemo(
    () => sortPluginsByDisplayOrder(rawUserPlugins, pluginOrder),
    [rawUserPlugins, pluginOrder],
  );
  const sidebarOrderablePlugins = useMemo(
    () => getSidebarOrderablePlugins(userPlugins),
    [userPlugins],
  );
  const sidebarPlacementByName = useMemo(
    () => resolveSidebarPluginPlacement(userPlugins),
    [userPlugins],
  );
  const totalPanels = sidebarOrderablePlugins.reduce((count, plugin) => count + sidebarPanelCount(plugin), 0);
  const hasSidebarOverflow = totalPanels > MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS;
  const canReorderSidebarPanels = sidebarOrderablePlugins.length > 1;
  const isReorderDisabled =
    !canReorderSidebarPanels || busyPlugin !== null || restarting || recoveryBusy || updateTarget !== null;

  const updatablePlugins = useMemo(
    () => userPlugins.filter(isRegistryUpdatablePlugin),
    [userPlugins],
  );
  const batchUpdateSummary = useMemo(
    () => summarizeBatchUpdateCheck(userPlugins, versionChecks, (key) => i18nService.t(key)),
    [userPlugins, versionChecks],
  );

  const attentionCount = useMemo(
    () => userPlugins.filter((plugin) => hasPluginIssue(plugin)).length,
    [userPlugins],
  );
  const availableUpdateCount = useMemo(
    () => userPlugins.filter((plugin) => (
      Boolean(getPluginRecommendedVersion(versionChecks[plugin.name]))
      && !isPluginPendingRestart(plugin.name, recovery)
    )).length,
    [recovery, userPlugins, versionChecks],
  );

  const effectiveFilter =
    (activeFilter === PluginListFilter.Attention && attentionCount === 0)
    || (activeFilter === PluginListFilter.Updatable && availableUpdateCount === 0)
      ? PluginListFilter.All
      : activeFilter;

  useEffect(() => {
    if (effectiveFilter !== activeFilter) {
      setActiveFilter(effectiveFilter);
    }
  }, [activeFilter, effectiveFilter]);

  const visiblePlugins = useMemo(
    () => userPlugins.filter((plugin) => {
      if (effectiveFilter === PluginListFilter.Attention && !hasPluginIssue(plugin)) {
        return false;
      }
      if (
        effectiveFilter === PluginListFilter.Updatable
        && !(
          Boolean(getPluginRecommendedVersion(versionChecks[plugin.name]))
          && !isPluginPendingRestart(plugin.name, recovery)
        )
      ) {
        return false;
      }
      const title = resolvePluginDisplayTitle(plugin, language, (key) => i18nService.t(key));
      const description = resolvePluginDisplayDescription(plugin, language);
      return matchesPluginSearch(plugin, searchQuery, title, description);
    }),
    [effectiveFilter, language, recovery, searchQuery, userPlugins, versionChecks],
  );

  const selectedPlugin = useMemo(
    () => (selectedPluginName ? userPlugins.find((plugin) => plugin.name === selectedPluginName) ?? null : null),
    [selectedPluginName, userPlugins],
  );

  useEffect(() => {
    if (selectedPluginName && !selectedPlugin) {
      setSelectedPluginName(null);
    }
  }, [selectedPlugin, selectedPluginName]);

  useEffect(() => {
    if (sidebarOrderModalOpen && !canReorderSidebarPanels) {
      setSidebarOrderModalOpen(false);
    }
  }, [canReorderSidebarPanels, sidebarOrderModalOpen]);

  const checkSinglePluginVersions = useCallback(async (packageName: string): Promise<void> => {
    if (!mountedRef.current) return;
    if (versionChecksRef.current[packageName]?.phase === 'checking') return;
    if (updateTargetRef.current?.name === packageName) return;

    setVersionChecks((prev) => ({
      ...prev,
      [packageName]: { phase: 'checking' },
    }));

    let list: DshPluginVersionList;
    let checkedAt = Date.now();
    try {
      const res = await dshHostService.checkPluginVersions({ name: packageName });
      if (res.ok && res.list) {
        list = res.list;
        checkedAt = res.checkedAt ?? Date.now();
      } else {
        list = {
          status: 'refused',
          problem: 'unknown',
          reason: res.error || i18nService.t('dshPluginsVersionsFailedOther'),
          attempts: [],
        };
      }
    } catch (error) {
      list = {
        status: 'refused',
        problem: 'unknown',
        reason: error instanceof Error ? error.message : String(error),
        attempts: [],
      };
    }

    if (!mountedRef.current) return;
    setVersionChecks((prev) => ({
      ...prev,
      [packageName]: { phase: 'done', checkedAt, list },
    }));
  }, []);

  const ensurePluginVersions = useCallback(
    (packageName: string) => {
      if (versionChecksRef.current[packageName] !== undefined) return;
      void checkSinglePluginVersions(packageName);
    },
    [checkSinglePluginVersions],
  );

  const hostHealthy = isHostPhaseHealthy(status?.phase);
  const changingVersion = recovery.phase === RecoveryPhase.Pending || recovery.phase === RecoveryPhase.Switching;
  const recoveryBlocked = busyPlugin !== null || restarting || recoveryBusy || updateTarget !== null || installTaskActive;
  const changesBlocked = changingVersion || !!recovery.error || busyPlugin !== null || restarting || recoveryBusy || updateTarget !== null;
  const updatesBlocked = changesBlocked || recovery.safe || !hostHealthy;
  const safeModeExitHint = recovery.safe ? t('dshRecoveryExitSafeModeHint') : undefined;

  const handleCheckAllUpdates = async () => {
    if (checkingAllUpdates || restarting || recoveryBusy || updateTarget !== null) return;
    setCheckingAllUpdates(true);
    setErrorMessage(null);
    try {
      const latestPlugins = await refresh();
      const targets = latestPlugins.filter(isRegistryUpdatablePlugin);
      for (const plugin of targets) {
        if (!mountedRef.current) break;
        await checkSinglePluginVersions(plugin.name);
      }
    } finally {
      if (mountedRef.current) {
        setCheckingAllUpdates(false);
      }
    }
  };

  const handlePinToSidebar = useCallback(
    (plugin: DshPluginEntry) => {
      if (isReorderDisabled) return;
      const nextOrder = pinPluginToSidebarOrder(
        userPlugins.map((entry) => entry.name),
        plugin.name,
      );
      setPluginOrder(nextOrder);
      void saveDshPluginOrder(nextOrder);
      setHighlightedPlugin(plugin.name);
      const title = resolvePluginDisplayTitle(plugin, language, (key) => i18nService.t(key));
      setNoticeMessage(i18nService.t('dshPluginsPinnedNotice').replace('{name}', title));
    },
    [isReorderDisabled, language, userPlugins],
  );

  const handleReorderSidebarPanels = useCallback(
    (nextPanelNames: string[]) => {
      if (isReorderDisabled) return;
      const nextOrder = applySidebarPanelSuborder(
        userPlugins.map((entry) => entry.name),
        nextPanelNames,
      );
      setPluginOrder(nextOrder);
      void saveDshPluginOrder(nextOrder);
    },
    [isReorderDisabled, userPlugins],
  );

  const handleOpenDetail = (plugin: DshPluginEntry) => {
    setSelectedPluginName(plugin.name);
    if (isRegistryUpdatablePlugin(plugin) && hostHealthy) {
      ensurePluginVersions(plugin.name);
    }
  };

  const handleOpenEmbeddedPanel = (plugin: DshPluginEntry) => {
    if (!plugin.panelId) return;
    const title = resolvePluginDisplayTitle(plugin, language, t);
    setSelectedPluginName(null);
    dispatchOpenEmbeddedPlugin({
      name: plugin.name,
      panelId: plugin.panelId,
      panelModule: plugin.panelModule,
      ...(plugin.panelKind ? { panelKind: plugin.panelKind } : {}),
      title,
      ...(plugin.icon ? { icon: plugin.icon } : {}),
    });
  };

  const handleOpenFullDshView = () => {
    setSelectedPluginName(null);
    void dshHostService.openEcosystemView();
  };

  const handleOpenUpdateModal = (
    plugin: DshPluginEntry,
    version: string,
    registry?: string | null,
  ) => {
    if (busyPlugin || restarting || recoveryBusy || updateTarget !== null) return;
    setSelectedPluginName(null);
    setUpdateTarget({
      name: plugin.name,
      title: resolvePluginDisplayTitle(plugin, language, t),
      fromVersion: plugin.version ?? '',
      toVersion: version,
      ...(registry !== undefined ? { registry } : {}),
    });
  };

  const handleRequestRemove = (plugin: DshPluginEntry) => {
    setSelectedPluginName(null);
    setRemoveTarget(plugin);
  };

  const handleRequestRollback = () => {
    setSelectedPluginName(null);
    setConfirmRecoveryAction(RecoveryAction.Restore);
  };

  const handleUpdateSettled = (outcome: DshPluginUpdateOutcome) => {
    const updatedName = updateTargetRef.current?.name;
    if (outcome.plugins) {
      setPlugins(outcome.plugins);
      setVersionChecks((prev) => dropStaleVersionChecks(outcome.plugins!, prev));
    }
    void refresh().then(() => {
      if (outcome.ok && updatedName && mountedRef.current) {
        void checkSinglePluginVersions(updatedName);
      }
    });
  };

  const applyMutationFeedback = (res: DshPluginMutationResult, appliedMessageKey: string) => {
    if (res.plugins) {
      setPlugins(res.plugins);
    }
    if (res.restartRequired) {
      setNoticeMessage(null);
    } else {
      setNoticeMessage(t(appliedMessageKey));
    }
  };

  const handleInstalled = (res: DshPluginMutationResult) => {
    setErrorMessage(null);
    applyMutationFeedback(res, res.enabled === false ? 'dshDesktopDisabled' : 'dshPluginsInstalledHot');
    if (res.bundle) {
      setHighlightedPlugin(res.bundle);
    }
    void refresh();
  };

  const handleBackgroundInstallOutcome = useCallback(
    (outcome: BackgroundInstallOutcome) => {
      if (outcome === BackgroundInstallOutcome.Done) {
        setErrorMessage(null);
        setNoticeMessage(i18nService.t('dshPluginsInstallBackgroundDone'));
      } else if (outcome === BackgroundInstallOutcome.Failed) {
        setNoticeMessage(null);
        setErrorMessage(i18nService.t('dshPluginsInstallBackgroundFailed'));
      } else if (outcome === BackgroundInstallOutcome.Cancelled) {
        setNoticeMessage(i18nService.t('dshPluginsInstallCancelledNotice'));
      }
    },
    [],
  );

  const handleToggleEnabled = async (plugin: DshPluginEntry, nextEnabled: boolean) => {
    if (busyPlugin || restarting || recoveryBusy) return;
    setBusyPlugin(plugin.name);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await dshHostService.setPluginEnabled(plugin.name, nextEnabled);
      if (!res.ok) {
        setErrorMessage(resolveMutationErrorMessage(res, 'dshEcosystemToggleFailed', t));
      } else {
        applyMutationFeedback(
          res,
          nextEnabled ? 'dshPluginsEnabledHot' : 'dshPluginsDisabledHot',
        );
      }
      await refresh();
    } finally {
      setBusyPlugin(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removeTarget || busyPlugin || restarting || recoveryBusy) return;
    const targetName = removeTarget.name;
    setRemoveTarget(null);
    setBusyPlugin(targetName);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await dshHostService.removePlugin(targetName);
      if (!res.ok) {
        setErrorMessage(resolveMutationErrorMessage(res, 'dshEcosystemRemoveFailed', t));
      } else {
        applyMutationFeedback(res, 'dshPluginsRemovedHot');
      }
      await refresh();
    } finally {
      setBusyPlugin(null);
    }
  };

  const handleRestart = async () => {
    if (restarting || recoveryBusy) return;
    setMoreMenuOpen(false);
    setRestarting(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const res = await dshHostService.restart();
      if (!res.ok) {
        if (mountedRef.current) {
          setErrorMessage(res.error || i18nService.t('dshPluginsRestartFailed'));
        }
        await refresh();
      } else {
        await refresh();
        const latest = latestRecoveryRef.current;
        if (mountedRef.current && latest.phase !== RecoveryPhase.Restored && !latest.safe && !latest.error) {
          setNoticeMessage(i18nService.t('dshPluginsRestartedSuccess'));
        }
      }
    } finally {
      if (mountedRef.current) {
        setRestarting(false);
      }
    }
  };

  const handleRunRecoveryAction = async (action: ConfirmableRecoveryAction) => {
    if (recoveryBusy || restarting) return;
    setRecoveryBusy(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const result = await dshHostService.pluginRecovery(action);
      if (result.error) {
        if (mountedRef.current) {
          setErrorMessage(i18nService.t(`dshRecoveryError_${result.error}`));
        }
      }
      await refresh();
    } catch {
      if (mountedRef.current) {
        setErrorMessage(i18nService.t(`dshRecoveryError_${RecoveryError.Failed}`));
      }
    } finally {
      if (mountedRef.current) {
        setRecoveryBusy(false);
        setConfirmRecoveryAction(null);
      }
    }
  };

  const handleDismissRestored = (noticeKey: string) => {
    setDismissedRecoveryKey(noticeKey);
    void saveDismissedDshRecoveryId(noticeKey);
  };

  const handleRepairProfile = async () => {
    if (recoveryBlocked) return;
    setRecoveryBusy(true);
    setProfileRepairing(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const result = await coworkService.repairOpenClawGatewayState();
      if (!result.success && mountedRef.current) {
        setErrorMessage(resolveOpenClawRepairError(result, false));
      }
      await refresh();
    } catch {
      if (mountedRef.current) {
        setErrorMessage(i18nService.t('openClawRepairFailed'));
      }
    } finally {
      if (mountedRef.current) {
        setProfileRepairing(false);
        setRecoveryBusy(false);
      }
    }
  };

  const handleRevealProfileBackup = async () => {
    const backupPath = recovery.backupPath;
    setMoreMenuOpen(false);
    if (!backupPath) return;
    setErrorMessage(null);
    const result = await window.electron.shell.showItemInFolder(backupPath).catch(() => null);
    if (!result?.success && mountedRef.current) {
      setErrorMessage(i18nService.t('showInFolderFailed'));
    }
  };

  const handleOpenProfileDir = () => {
    setMoreMenuOpen(false);
    void dshHostService.openProfileDir();
  };

  const automaticBaseMode = isAutomaticBaseMode(recovery.profileRecovery);
  const showProfileBackupAction = shouldShowProfileBackupAction(recovery);
  const showSafeModeAction = shouldShowSafeModeAction({
    recovery,
    hostPhase: status?.phase,
    userPluginCount: userPlugins.length,
  });
  const menuHostStatus = resolveMenuHostStatus(status?.phase, recovery.safe);
  const statusDotClass =
    menuHostStatus.tone === MenuHostStatusTone.Ready
      ? 'bg-emerald-500'
      : menuHostStatus.tone === MenuHostStatusTone.Safe
        ? 'bg-amber-500'
        : menuHostStatus.tone === MenuHostStatusTone.Failed
          ? 'bg-red-500'
          : 'bg-amber-400 animate-pulse';
  const recoveryBanner = resolvePluginRecoveryBanner({
    hostPhase: status?.phase,
    recovery,
    restartRequired,
    dismissedRecoveryKey,
  });
  const recoveryPluginTitle = resolveRecoveryPluginTitle(recovery.name, plugins, language, t);
  const cua = useComputerUse();
  const showCua = cua.available && (!searchQuery.trim()
    || '电脑操作 computer use cua'.includes(searchQuery.trim().toLowerCase()));
  const showSearchInput = cua.available || userPlugins.length >= SIDEBAR_SEARCH_THRESHOLD || searchQuery.length > 0;
  const showBatchSummaryText = Boolean(
    batchUpdateSummary
    && (availableUpdateCount === 0 || batchUpdateSummary.tone === BatchUpdateCheckSummaryTone.Error),
  );

  const getPluginPresentation = (plugin: DshPluginEntry) => {
    const title = resolvePluginDisplayTitle(plugin, language, t);
    const description = resolvePluginDisplayDescription(plugin, language);
    const versionLabel = formatPluginVersion(plugin.version);
    const isWebOnly = plugin.surface === DshPluginSurface.WebOnly;
    const hasEmbeddedPanel = hasEmbeddablePluginPanel(plugin);
    const showWebOnlyBadge = isWebOnly && !plugin.catalogPending && !hasEmbeddedPanel && !hasSessionExtension(plugin);
    const canOpenPanel = canOpenEmbeddedPluginPanel(plugin);
    const canOpenFull = canOpenInFullDshView(plugin);
    const sidebarPlacement = sidebarPlacementByName[plugin.name];
    const isRegistryUpdatable = isRegistryUpdatablePlugin(plugin);
    const versionCheck = versionChecks[plugin.name];
    const recommendedVersion = getPluginRecommendedVersion(versionCheck);
    const recommendedVersionLabel = formatPluginVersion(recommendedVersion);
    const checkedRegistry = getPluginVersionCheckRegistry(versionCheck);
    const hasBlockedNewer =
      !recommendedVersion
      && versionCheck?.phase === 'done'
      && versionCheck.list.status === 'listed'
      && versionCheck.list.versions.length > 0;
    const hasIncompatibleStable =
      hasBlockedNewer
      && versionCheck.phase === 'done'
      && versionCheck.list.status === 'listed'
      && versionCheck.list.versions.some((v) => !v.prerelease && v.incompatible !== undefined);
    const checkFailed =
      versionCheck?.phase === 'done' && versionCheck.list.status === 'refused';
    const pendingRestart = isPluginPendingRestart(plugin.name, recovery);
    const pendingVersionLabel = pendingRestart ? formatPluginVersion(recovery.to) : null;
    const canRollback = shouldShowPluginRollback(plugin.name, recovery);
    const rollbackVersionLabel = canRollback
      ? (formatPluginVersion(recovery.from) ?? recovery.from ?? '')
      : null;

    return {
      title,
      description,
      versionLabel,
      showWebOnlyBadge,
      canOpenPanel,
      canOpenFull,
      sidebarPlacement,
      isRegistryUpdatable,
      versionCheck,
      recommendedVersion: recommendedVersion ?? null,
      recommendedVersionLabel,
      checkedRegistry,
      hasBlockedNewer,
      hasIncompatibleStable,
      checkFailed,
      pendingRestart,
      pendingVersionLabel,
      canRollback,
      rollbackVersionLabel,
    };
  };

  const selectedPresentation = selectedPlugin ? getPluginPresentation(selectedPlugin) : null;

  return (
    <div className="space-y-4">
      <WorkbenchOfficeSettings />
      {/* Top Toolbar (aligned with Skills & MCP ManagementSearchHeader) */}
      <div className="relative z-20">
        <ManagementSearchHeader description={t('dshPluginsPageSubtitle')}>
          {showSearchInput && (
            <div className="management-search-header__search relative min-w-0">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('dshPluginsSearchPlaceholder')}
                aria-label={t('dshPluginsSearchPlaceholder')}
                className="h-8 w-full rounded-lg border border-border bg-surface pl-8 pr-7 text-xs text-foreground placeholder-secondary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={t('close')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-secondary transition-colors hover:text-foreground"
                >
                  <XMarkIcon className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setInstallModalOpen(true)}
            disabled={changesBlocked || recovery.safe}
            title={safeModeExitHint}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-action px-3 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {installTaskActive ? (
              <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PlusIcon className="h-3.5 w-3.5 stroke-[2.2]" />
            )}
            {installTaskActive ? t('dshPluginsInstallViewTask') : t('dshPluginsInstallModalTitle')}
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              aria-label={t('dshPluginsMoreActions')}
              title={t('dshPluginsMoreActions')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <EllipsisHorizontalIcon className="h-4 w-4" />
            </button>

            {moreMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 z-30 mt-1.5 w-60 rounded-xl border border-border bg-surface p-1 shadow-popover"
              >
                {status && (
                  <>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-secondary">
                      <span className="flex items-center gap-1.5">
                        <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
                        {t(menuHostStatus.labelKey)}
                      </span>
                      <span className="font-mono opacity-80">
                        DSH {status.runtimeVersion}
                      </span>
                    </div>
                    <div className="my-1 h-px bg-border" role="separator" />
                  </>
                )}

                <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-secondary/75">
                  {t('dshPluginsMenuGroupViews')}
                </div>

                {canReorderSidebarPanels && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isReorderDisabled}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setSidebarOrderModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                  >
                    <ArrowsUpDownIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">
                      {t('dshPluginsSidebarOrderMenuItem')}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setRuntimeModeModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  <AgentPresetIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('dshAdvancedRuntimeModeTitle')}</span>
                  {runtimeModeEnabled && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setSessionExtensionsModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  <Squares2X2Icon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('dshSessionExtensionsTitle')}</span>
                  {sessionExtensionsActive && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={!hostHealthy}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void dshHostService.openEcosystemView();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                >
                  <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('dshPluginsEmbeddedOpenFullView')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={handleOpenProfileDir}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  <FolderOpenIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  <span className="min-w-0 flex-1 truncate">{t('dshPluginsOpenDataDir')}</span>
                </button>

                <div className="my-1 h-px bg-border" role="separator" />
                <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-secondary/75">
                  {t('dshPluginsMenuGroupMaintenance')}
                </div>

                <button
                  type="button"
                  role="menuitem"
                  disabled={restarting || recoveryBusy}
                  onClick={() => void handleRestart()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                >
                  <ArrowPathIcon className={`h-3.5 w-3.5 shrink-0 text-secondary ${restarting ? 'animate-spin' : ''}`} />
                  <span className="min-w-0 flex-1 truncate">
                    {restarting ? t('dshPluginsRestarting') : t('dshEcosystemRestartHost')}
                  </span>
                </button>

                {showProfileBackupAction && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleRevealProfileBackup()}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                  >
                    <FolderOpenIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">{t('openClawRepairViewBackup')}</span>
                  </button>
                )}

                {showSafeModeAction && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={recoveryBlocked}
                    title={recovery.safe ? undefined : t('dshRecoverySafeMenuTooltip')}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setConfirmRecoveryAction(recovery.safe ? RecoveryAction.Normal : RecoveryAction.Safe);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                  >
                    <ShieldCheckIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">
                      {t(recovery.safe ? 'dshRecoveryAction_normal' : 'dshRecoveryAction_safe')}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </ManagementSearchHeader>
      </div>

      {/* Profile Recovery & Unified Engine Banner */}
      <PluginProfileRecoveryBanner
        state={recovery.profileRecovery}
        hasBackup={showProfileBackupAction}
        blocked={recoveryBlocked}
        repairing={profileRepairing}
        onRepair={() => void handleRepairProfile()}
        onRevealBackup={() => void handleRevealProfileBackup()}
      />
      <PluginRecoveryBanner
        banner={recoveryBanner}
        pluginTitle={recoveryPluginTitle}
        isSafeMode={recovery.safe}
        hideSafeModeToggle={automaticBaseMode}
        restarting={restarting}
        blocked={recoveryBlocked}
        onRestart={() => void handleRestart()}
        onRefresh={() => void refresh()}
        onRequestAction={setConfirmRecoveryAction}
        onClearStale={() => void handleRunRecoveryAction(RecoveryAction.Discard)}
        onDismissRestored={handleDismissRestored}
      />

      {/* Feedback Banners */}
      {noticeMessage && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <span>{noticeMessage}</span>
          <button
            type="button"
            onClick={() => setNoticeMessage(null)}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label={t('close')}
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-300/70 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-300">
          <span className="min-w-0 break-words">{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label={t('close')}
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Installed Plugins Card Grid */}
      {showCua && <BuiltinComputerUseCard cua={cua} initiallyOpen={openComputerUse} />}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-secondary">
              {t('dshPluginsInstalledHeading')}
              {userPlugins.length > 0 ? ` (${userPlugins.length})` : ''}
            </h4>

            {attentionCount > 0 && (
              <button
                type="button"
                aria-pressed={effectiveFilter === PluginListFilter.Attention}
                onClick={() => setActiveFilter((prev) => (
                  prev === PluginListFilter.Attention ? PluginListFilter.All : PluginListFilter.Attention
                ))}
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  effectiveFilter === PluginListFilter.Attention
                    ? 'bg-red-600 text-white'
                    : 'bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400'
                }`}
              >
                {t('dshPluginsFilterAttention').replace('{count}', String(attentionCount))}
              </button>
            )}

            {availableUpdateCount > 0 && (
              <button
                type="button"
                aria-pressed={effectiveFilter === PluginListFilter.Updatable}
                onClick={() => setActiveFilter((prev) => (
                  prev === PluginListFilter.Updatable ? PluginListFilter.All : PluginListFilter.Updatable
                ))}
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  effectiveFilter === PluginListFilter.Updatable
                    ? 'bg-primary text-white'
                    : 'bg-primary-muted text-primary hover:bg-primary/20'
                }`}
              >
                {t('dshPluginsFilterUpdatable').replace('{count}', String(availableUpdateCount))}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {showBatchSummaryText && batchUpdateSummary && (
              <span
                className={`mr-1.5 text-xs ${
                  batchUpdateSummary.tone === BatchUpdateCheckSummaryTone.Error
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-secondary'
                }`}
              >
                {batchUpdateSummary.text}
              </span>
            )}

            {hasSidebarOverflow && (
              <button
                type="button"
                disabled={isReorderDisabled}
                onClick={() => setSidebarOrderModalOpen(true)}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowsUpDownIcon className="h-3.5 w-3.5" />
                {t('dshPluginsSidebarOrderBtn')}
              </button>
            )}

            {updatablePlugins.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCheckAllUpdates()}
                disabled={updatesBlocked || checkingAllUpdates}
                title={safeModeExitHint}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowPathIcon className={`h-3.5 w-3.5 ${checkingAllUpdates ? 'animate-spin' : ''}`} />
                {checkingAllUpdates
                  ? t('dshPluginsCheckingUpdatesBtn')
                  : t('dshPluginsCheckUpdatesBtn')}
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-border bg-surface px-4 py-8 text-center text-xs text-secondary">
            <ArrowPathIcon className="mx-auto mb-2 h-4 w-4 animate-spin text-secondary" />
            {t('dshPluginsLoading')}
          </div>
        ) : userPlugins.length === 0 && showCua ? null : userPlugins.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-surface/50 px-6 py-10 text-center">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-primary-muted text-primary">
              <PuzzlePieceIcon className="h-5 w-5" />
            </span>
            <h5 className={`mt-3 font-medium text-foreground ${SETTINGS_ITEM_TITLE_TEXT}`}>
              {t('dshPluginsEmptyTitle')}
            </h5>
            <p className={`mt-1 max-w-md ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {t('dshPluginsEmptyDesc')}
            </p>
            <button
              type="button"
              onClick={() => setInstallModalOpen(true)}
              className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              {t('dshPluginsInstallModalTitle')}
            </button>
          </div>
        ) : visiblePlugins.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-surface/40 px-4 py-10 text-center text-xs text-secondary">
            {t('dshPluginsSearchEmpty')}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {visiblePlugins.map((plugin) => {
              const info = getPluginPresentation(plugin);
              const isBusy = busyPlugin === plugin.name;
              const isFailed = plugin.health === DshPluginHealth.Failed;
              const statusBadge = resolvePluginCardStatus({
                plugin,
                pendingRestart: info.pendingRestart,
                checkFailed: info.checkFailed,
                hasBlockedNewer: info.hasBlockedNewer,
                hasIncompatibleStable: info.hasIncompatibleStable,
                showWebOnlyBadge: info.showWebOnlyBadge,
                hasSidebarOverflow,
                sidebarPlacement: info.sidebarPlacement,
              });
              const showCardUpdate = Boolean(info.recommendedVersion && !info.pendingRestart);
              const menuItems: CardOverflowMenuItem[] = [];

              if (info.canOpenPanel) {
                menuItems.push({
                  key: 'open-panel',
                  label: t('dshPluginsOpenPluginPanel'),
                  icon: <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />,
                  onSelect: () => handleOpenEmbeddedPanel(plugin),
                });
              } else if (info.canOpenFull && hostHealthy) {
                menuItems.push({
                  key: 'open-full',
                  label: t('dshPluginsOpenFullShort'),
                  icon: <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />,
                  onSelect: handleOpenFullDshView,
                });
              }

              if (
                hasSidebarOverflow
                && info.sidebarPlacement === SidebarPluginPlacement.Overflow
                && !isFailed
              ) {
                menuItems.push({
                  key: 'pin-sidebar',
                  label: t('dshPluginsPinToSidebar'),
                  icon: <MapPinIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />,
                  disabled: isReorderDisabled,
                  onSelect: () => handlePinToSidebar(plugin),
                });
              }

              if (info.canRollback && info.rollbackVersionLabel) {
                menuItems.push({
                  key: 'rollback',
                  label: t('dshRecoveryRollbackBtn').replace('{version}', info.rollbackVersionLabel),
                  icon: <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />,
                  disabled: recoveryBlocked,
                  onSelect: handleRequestRollback,
                });
              }

              menuItems.push({
                key: 'details',
                label: t('dshPluginsViewDetails'),
                icon: <InformationCircleIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />,
                onSelect: () => handleOpenDetail(plugin),
              });

              if (plugin.removable !== false) {
                menuItems.push({
                  key: 'remove',
                  label: t('dshPluginsRemoveConfirmTitle'),
                  icon: <TrashIcon className="h-3.5 w-3.5 shrink-0" />,
                  destructive: true,
                  separatorBefore: true,
                  disabled: changesBlocked || recovery.safe,
                  onSelect: () => handleRequestRemove(plugin),
                });
              }

              return (
                <PluginCard
                  key={plugin.name}
                  plugin={plugin}
                  title={info.title}
                  description={info.description}
                  versionLabel={info.versionLabel}
                  statusBadge={statusBadge}
                  hasIssue={hasPluginIssue(plugin)}
                  canOpenPanel={info.canOpenPanel}
                  recommendedVersionLabel={showCardUpdate ? info.recommendedVersionLabel : null}
                  updateDisabled={updatesBlocked}
                  isBusy={isBusy}
                  toggleDisabled={changesBlocked || (recovery.safe && !plugin.enabled)}
                  toggleTitle={recovery.safe && !plugin.enabled ? t('dshRecoverySafeDisableOnlyHint') : undefined}
                  highlighted={highlightedPlugin === plugin.name}
                  menuItems={menuItems}
                  onOpenDetail={() => handleOpenDetail(plugin)}
                  onOpenPanel={() => handleOpenEmbeddedPanel(plugin)}
                  onUpdate={() => {
                    if (info.recommendedVersion) {
                      handleOpenUpdateModal(plugin, info.recommendedVersion, info.checkedRegistry);
                    }
                  }}
                  onToggleEnabled={() => void handleToggleEnabled(plugin, !plugin.enabled)}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Collapsed System Core Components (read-only, hidden by default) */}
      {coreComponents.length > 0 && (
        <section className="pt-1">
          <button
            type="button"
            onClick={() => setCoreExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-secondary transition-colors hover:text-foreground"
          >
            {coreExpanded
              ? <ChevronDownIcon className="h-3.5 w-3.5" />
              : <ChevronRightIcon className="h-3.5 w-3.5" />}
            <span>
              {t('dshPluginsCoreComponentsToggle').replace('{count}', String(coreComponents.length))}
            </span>
          </button>

          {coreExpanded && (
            <div className="mt-2 divide-y divide-border rounded-xl border border-border bg-surface/60">
              {coreComponents.map((component) => {
                const label = resolvePluginDisplayTitle(component, language, t);
                const versionLabel = formatPluginVersion(component.version);
                return (
                  <div
                    key={component.name}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">{label}</span>
                        {versionLabel && (
                          <span className="font-mono text-[11px] text-secondary">{versionLabel}</span>
                        )}
                      </div>
                      {label !== component.name && (
                        <div className="truncate font-mono text-[11px] text-secondary/75">
                          {component.name}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 rounded-full bg-surface-raised px-2 py-0.5 text-[11px] text-secondary">
                      {t('dshEcosystemManagedBadge')}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Plugin Detail Modal (App Store product page) */}
      <DshPluginDetailModal
        plugin={selectedPlugin}
        title={selectedPresentation?.title ?? ''}
        description={selectedPresentation?.description}
        versionLabel={selectedPresentation?.versionLabel ?? null}
        hostHealthy={hostHealthy}
        isBusy={selectedPlugin !== null && busyPlugin === selectedPlugin.name}
        pendingRestart={selectedPresentation?.pendingRestart ?? false}
        pendingVersionLabel={selectedPresentation?.pendingVersionLabel ?? null}
        recommendedVersion={selectedPresentation?.recommendedVersion ?? null}
        recommendedVersionLabel={selectedPresentation?.recommendedVersionLabel ?? null}
        checkedRegistry={selectedPresentation?.checkedRegistry}
        isRegistryUpdatable={selectedPresentation?.isRegistryUpdatable ?? false}
        versionCheck={selectedPresentation?.versionCheck}
        canOpenPanel={selectedPresentation?.canOpenPanel ?? false}
        canOpenFullDshView={selectedPresentation?.canOpenFull ?? false}
        sidebarPlacement={selectedPresentation?.sidebarPlacement}
        hasSidebarOverflow={hasSidebarOverflow}
        canRollback={selectedPresentation?.canRollback ?? false}
        rollbackVersionLabel={selectedPresentation?.rollbackVersionLabel ?? null}
        updatesBlocked={updatesBlocked}
        recoveryBlocked={recoveryBlocked}
        toggleDisabled={
          selectedPlugin === null
          || changesBlocked
          || (recovery.safe && !selectedPlugin.enabled)
        }
        toggleTitle={
          selectedPlugin && recovery.safe && !selectedPlugin.enabled
            ? t('dshRecoverySafeDisableOnlyHint')
            : undefined
        }
        removeDisabled={changesBlocked || recovery.safe}
        removeTitle={safeModeExitHint ?? t('dshEcosystemRemoveBtn')}
        pinDisabled={isReorderDisabled}
        onClose={() => setSelectedPluginName(null)}
        onOpenPanel={panel => {
          if (selectedPlugin) handleOpenEmbeddedPanel({ ...selectedPlugin, ...panel });
        }}
        onOpenFullDshView={handleOpenFullDshView}
        onPinToSidebar={() => {
          if (selectedPlugin) handlePinToSidebar(selectedPlugin);
        }}
        onRecheckVersions={() => {
          if (selectedPlugin) void checkSinglePluginVersions(selectedPlugin.name);
        }}
        onSelectUpdate={(version, registry) => {
          if (selectedPlugin) handleOpenUpdateModal(selectedPlugin, version, registry);
        }}
        onRequestRollback={handleRequestRollback}
        onToggleEnabled={() => {
          if (selectedPlugin) void handleToggleEnabled(selectedPlugin, !selectedPlugin.enabled);
        }}
        onRequestRemove={() => {
          if (selectedPlugin) handleRequestRemove(selectedPlugin);
        }}
      />

      {/* Sidebar Order Mini Modal (panel plugins only) */}
      <DshPluginSidebarOrderModal
        isOpen={sidebarOrderModalOpen && canReorderSidebarPanels}
        plugins={sidebarOrderablePlugins}
        placementByName={sidebarPlacementByName}
        language={language}
        disabled={isReorderDisabled}
        onReorder={handleReorderSidebarPanels}
        onClose={() => setSidebarOrderModalOpen(false)}
      />

      {/* Advanced Runtime Modes Modal */}
      <DshAdvancedRuntimeModeModal
        isOpen={runtimeModeModalOpen}
        onClose={() => setRuntimeModeModalOpen(false)}
        hostHealthy={hostHealthy}
      />

      {/* Session Extension Views Modal */}
      <DshSessionExtensionsModal
        isOpen={sessionExtensionsModalOpen}
        onClose={() => setSessionExtensionsModalOpen(false)}
      />

      {/* Install Modal */}
      <DshPluginInstallModal
        plugins={plugins}
        isOpen={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        onInstalled={handleInstalled}
        onRestartHost={handleRestart}
        onActiveInstallChange={setInstallTaskActive}
        onBackgroundOutcome={handleBackgroundInstallOutcome}
      />

      {/* Update Modal */}
      <DshPluginUpdateModal
        target={updateTarget}
        onClose={() => setUpdateTarget(null)}
        onSettled={handleUpdateSettled}
        onRestartHost={handleRestart}
      />

      {/* Recovery / Safe Mode Confirmation Modal */}
      <PluginRecoveryConfirmModal
        action={confirmRecoveryAction}
        pluginTitle={recoveryPluginTitle}
        fromVersion={recovery.from}
        toVersion={recovery.to}
        busy={recoveryBusy}
        onCancel={() => setConfirmRecoveryAction(null)}
        onConfirm={(action) => void handleRunRecoveryAction(action)}
      />

      {/* Remove Confirmation Modal */}
      <Modal
        isOpen={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        onEscape={() => setRemoveTarget(null)}
        overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
        className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
      >
        <h3 className="text-base font-semibold text-foreground">{t('dshPluginsRemoveConfirmTitle')}</h3>
        <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
          {t('dshPluginsRemoveConfirmDesc').replace(
            '{name}',
            removeTarget ? resolvePluginDisplayTitle(removeTarget, language, t) : '',
          )}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setRemoveTarget(null)}
            className="rounded-xl border border-border px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmRemove()}
            className="rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700"
          >
            {t('dshEcosystemRemoveBtn')}
          </button>
        </div>
      </Modal>
    </div>
  );
};
