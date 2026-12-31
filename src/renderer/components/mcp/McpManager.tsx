import { XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import { ArrowPathIcon, ArrowRightStartOnRectangleIcon, CheckIcon, PlusIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { shallowEqual, useDispatch, useSelector } from 'react-redux';

import { McpAuthMode, McpOAuthErrorCode, McpOAuthState } from '../../../shared/mcp/auth';
import { cliConnectorIds, type CliConnectProgress, CliConnectStage, isCliConnectorId, WECOM_CONNECTOR_ID } from '../../../shared/mcp/cliConnector';
import { getQichachaServiceUrl, McpManagedConnection, McpManagedProvider, McpToolStatus, QICHACHA_SERVICES } from '../../../shared/mcp/constants';
import { NeteaseMail } from '../../../shared/neteaseMail/constants';
import { mcpCategories, neteaseMailEntry, selectMarketplaceRegistry, supportedMarketplaceEntries } from '../../data/mcpRegistry';
import { teamMcpCards } from '../../features/enterpriseAccount/teamMcp';
import { isTestModeEnabled } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import { mcpService } from '../../services/mcp';
import { buildOAuthRegistryInstallData, isOAuthRegistryEntry } from '../../services/mcpMarketplaceInstall';
import {
  buildInstalledMcpItems,
  getRegistryEntryDisplayName,
  getRegistryEntryExamples,
  getRegistryEntryLocalizedDescription,
  getRegistryEntryRequiredKeyCount,
  McpInstalledItem,
  pickMcpConnectorText,
} from '../../services/mcpRegistryPresentation';
import { skillService } from '../../services/skill';
import { changeTeamMcp } from '../../services/teamMcp';
import { type AppDispatch, RootState } from '../../store';
import { checkCliConnection, cliLoginVerified, readWecomRecovery, setMcpServers } from '../../store/slices/mcpSlice';
import { setSkills } from '../../store/slices/skillSlice';
import { McpMarketplaceCategoryInfo,McpRegistryEntry, McpServerConfig, McpServerFormData } from '../../types/mcp';
import {
  CARD_SECONDARY_PILL_CLASS,
  DETAIL_SECONDARY_PILL_CLASS,
} from '../common/actionPillStyles';
import CardOverflowMenu, { type CardOverflowMenuItem } from '../common/CardOverflowMenu';
import CardToggle from '../common/CardToggle';
import ManagementSearchHeader from '../common/ManagementSearchHeader';
import { MANAGEMENT_BODY_TEXT, MANAGEMENT_META_TEXT, MANAGEMENT_TITLE_TEXT } from '../common/managementTypography';
import Modal from '../common/Modal';
import ContextCleanupBanner from '../cowork/ContextCleanupBanner';
import ErrorMessage from '../ErrorMessage';
import EditIcon from '../icons/EditIcon';
import PlusCircleIcon from '../icons/PlusCircleIcon';
import SearchIcon from '../icons/SearchIcon';
import TrashIcon from '../icons/TrashIcon';
import NeteaseMailConnectionDialog from '../mail/NeteaseMailConnectionDialog';
import Toast, { ToastPlacement } from '../Toast';
import {
  getFormAnalyticsParams,
  getRegistryAnalyticsParams,
  getServerAnalyticsParams,
  reportMcpAction,
} from './analytics';
import ConnectorDialog from './ConnectorDialog';
import McpCard from './McpCard';
import McpDetailModal, { type McpDetailInfoRow, type McpDetailStat } from './McpDetailModal';
import McpServerFormModal from './McpServerFormModal';
import { MCP_TAB_LABEL_KEYS, MCP_TAB_ORDER, McpTab, mcpTabsForTeam } from './mcpTabs';
import { describeMcpToolFilter } from './mcpToolFilterLabels';
import TeamMcpCards from './TeamMcpCards';

const WECOM_CHECK_TIMEOUT_MS = 5_000;

// Allow 288px per card and 16px between cards, up to three columns.
const CONNECTOR_GRID_CLASS =
  'grid grid-cols-1 gap-4 [@container_(min-width:592px)]:grid-cols-2 [@container_(min-width:896px)]:grid-cols-3';
const TRANSPORT_BADGE_CLASS = 'shrink-0 rounded bg-surface-raised px-1.5 py-0.5 font-medium';

const CLI_PROGRESS_LABELS: Record<CliConnectStage, string> = {
  [CliConnectStage.Preparing]: 'mcpPreparingConnector',
  [CliConnectStage.Downloading]: 'mcpDownloadingConnector',
  [CliConnectStage.Installing]: 'mcpInstallingConnectorDependencies',
  [CliConnectStage.Authorizing]: 'mcpWaitingForConnectorAuth',
  [CliConnectStage.Finishing]: 'mcpVerifyingConnector',
};

const LAUNCH_STATUS_COLORS: Record<string, string> = {
  pending: 'bg-gray-500/10 text-gray-600 dark:text-gray-300',
  installing: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  ready: 'bg-green-500/10 text-green-600 dark:text-green-400',
  failed: 'bg-red-500/10 text-red-600 dark:text-red-400',
  unsupported: 'bg-gray-500/10 text-gray-600 dark:text-gray-300',
};

const isQichachaRegistryEntry = (entry: McpRegistryEntry): boolean =>
  entry.oauthProvider === McpManagedProvider.Qichacha;

const isOAuthRemoteServer = (server: McpServerConfig): boolean =>
  server.registryId !== NeteaseMail.RegistryId && server.transportType !== 'stdio' && server.auth === McpAuthMode.OAuth;

/** How a remote OAuth server's sign-in reads on its card and in its detail. */
const OAuthPhase = {
  SigningIn: 'signing-in',
  SignedIn: 'signed-in',
  SignedOut: 'signed-out',
  // Not loaded by OpenClaw (disabled, or no model configured yet), or the status read failed.
  Unknown: 'unknown',
} as const;
type OAuthPhase = typeof OAuthPhase[keyof typeof OAuthPhase];

const OAUTH_BADGE_BASE_CLASS = 'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium';

const OAUTH_PHASE_BADGES: Record<Exclude<OAuthPhase, typeof OAuthPhase.Unknown>, { labelKey: string; className: string }> = {
  [OAuthPhase.SigningIn]: { labelKey: 'mcpOAuthSigningIn', className: 'bg-gray-500/10 text-gray-600 dark:text-gray-300' },
  [OAuthPhase.SignedIn]: { labelKey: 'mcpOAuthSignedIn', className: 'bg-green-500/10 text-green-600 dark:text-green-400' },
  [OAuthPhase.SignedOut]: { labelKey: 'mcpOAuthNotSignedIn', className: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
};

const OAUTH_ERROR_MESSAGE_KEYS: Partial<Record<McpOAuthErrorCode, string>> = {
  [McpOAuthErrorCode.AlreadyInProgress]: 'mcpOAuthSignInInProgress',
  [McpOAuthErrorCode.CallbackUnavailable]: 'mcpOAuthCallbackUnavailable',
  [McpOAuthErrorCode.Timeout]: 'mcpOAuthSignInTimeout',
  [McpOAuthErrorCode.RuntimeUnavailable]: 'mcpOAuthRuntimeUnavailable',
};

type RegistryGroupItem = Extract<McpInstalledItem, { kind: 'registryGroup' }>;

type DeleteTarget =
  | { kind: 'server'; id: string; name: string; server: McpServerConfig }
  | {
    kind: 'registryGroup';
    id: string;
    name: string;
    registryId: string;
    servers: McpServerConfig[];
    registryEntry?: McpRegistryEntry;
  };

/** Which card's detail dialog is open. Held by id so it tracks live data. */
type DetailTarget =
  | { kind: 'server'; id: string }
  | { kind: 'registryGroup'; registryId: string }
  | { kind: 'marketplace'; entryId: string };

/** "All" leads and resolves via i18n; remote categories carry their own names. */
const buildCategoryOptions = (
  categories: McpMarketplaceCategoryInfo[],
): Array<{ id: string; key: string; name_zh?: string; name_en?: string }> => [
  { id: 'all', key: 'mcpCategoryAll' },
  ...categories
    .filter(category => category.id !== 'all')
    .map(category => ({
      id: category.id,
      key: '',
      name_zh: category.name_zh,
      name_en: category.name_en,
    })),
];

/** Match the skill cards and Expert Plaza's hover/focus actions. */
const CARD_ACTION_REVEAL_CLASS =
  'invisible group-hover:visible group-focus-within:visible';
const MCP_CARD_ACTION_CLASS =
  'inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-lg bg-action px-3 '
  + `${MANAGEMENT_META_TEXT} font-semibold text-action-foreground transition-colors hover:bg-action-hover `
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 '
  + 'focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50';
const MCP_DETAIL_ACTION_CLASS =
  'inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-full bg-action px-5 '
  + `${MANAGEMENT_BODY_TEXT} font-semibold text-action-foreground transition-colors hover:bg-action-hover `
  + 'disabled:cursor-not-allowed disabled:opacity-50';

const McpManager: React.FC<{ onReturnToTask?: (sessionId: string) => Promise<void> }> = ({ onReturnToTask }) => {
  const dispatch = useDispatch<AppDispatch>();
  const servers = useSelector((state: RootState) => state.mcp.servers);
  const wecomRecovery = useSelector((state: RootState) => state.mcp.wecomRecovery);
  const wecomRecoveryReadFailed = useSelector((state: RootState) => state.mcp.wecomRecoveryReadFailed);
  const readingWecomRecovery = useSelector((state: RootState) => Boolean(state.mcp.wecomRecoveryRequestId));
  const [wecomRetryAttempt, setWecomRetryAttempt] = useState(0);
  const [wecomCheckTimedOut, setWecomCheckTimedOut] = useState(false);
  const cliChecks = useSelector((state: RootState) => state.mcp.cliChecks);
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [serversLoaded, setServersLoaded] = useState(false);

  const [activeTab, setActiveTab] = useState<McpTab>(MCP_TAB_ORDER[0]);
  const context = useSelector((state: RootState) => state.enterpriseAccount.context);
  const teamInstalls = useSelector((state: RootState) => state.enterpriseAccount.mcpInstalls);
  const policy = context?.mcpPolicy;
  const allowCustom = policy?.allowCustom !== false;
  const disabledOfficial = useMemo(() => new Set(policy?.disabledOfficialIds), [policy]);
  const teamCount = policy?.teamConnectors.length ?? 0;
  // Switch before paint when a policy refresh removes the active team tab.
  useLayoutEffect(() => {
    if (!teamCount && activeTab === McpTab.Team) setActiveTab(McpTab.Marketplace);
  }, [activeTab, teamCount]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionError, setActionError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<DeleteTarget | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isMailConnectionOpen, setIsMailConnectionOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServerConfig | null>(null);
  const [installingRegistry, setInstallingRegistry] = useState<McpRegistryEntry | null>(null);
  const [connectingRegistryId, setConnectingRegistryId] = useState<string | null>(null);
  const [cliProgress, setCliProgress] = useState<CliConnectProgress | null>(null);
  const [oauthStates, setOAuthStates] = useState<Record<string, McpOAuthState>>({});
  const pkulawServerId = servers.find(server => server.registryId === McpManagedProvider.Pkulaw && server.enabled
    && oauthStates[server.id] === McpOAuthState.Authorized)?.id;
  const [pkulawTools, setPkulawTools] = useState<{ id: string; status: McpToolStatus } | null>(null);
  const readyPkulawId = pkulawTools?.status === McpToolStatus.Ready ? pkulawTools.id : null;
  useEffect(() => {
    setPkulawTools(null);
    if (!pkulawServerId) return;
    let disposed = false;
    let pending = false;
    const check = async () => {
      if (pending || document.hidden) return;
      pending = true;
      const status = await mcpService.getToolStatus(pkulawServerId);
      pending = false;
      if (!disposed) setPkulawTools(previous => previous?.id === pkulawServerId && previous.status === status
        ? previous : { id: pkulawServerId, status });
    };
    void check();
    const timer = window.setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [pkulawServerId]);
  const [signingInServerId, setSigningInServerId] = useState<string | null>(null);
  // Set once the first `mcp status` read finishes. If that read fails, the sign-in
  // button still appears, since it is then the only way to get a token.
  const [oauthStatusReady, setOAuthStatusReady] = useState(false);
  const connectionAttempt = useRef<{ cancelled: boolean; serverId?: string; cliId?: string } | null>(null);
  const cancelConnectionAttempt = useCallback(() => {
    const attempt = connectionAttempt.current;
    if (!attempt || attempt.cancelled) return;
    attempt.cancelled = true;
    if (attempt.cliId) {
      connectionAttempt.current = null;
      setCliProgress(null);
      setConnectingRegistryId(null);
      void window.electron.mcp.cancelCli(attempt.cliId).catch(error => {
        if (!connectionAttempt.current) setActionError(error instanceof Error ? error.message : i18nService.t('mcpOAuthSignInFailed'));
      });
    }
    if (attempt.serverId) void mcpService.oauthCancel(attempt.serverId);
  }, []);
  useEffect(() => cancelConnectionAttempt, [cancelConnectionAttempt]);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [initialCache] = useState(() => mcpService.getCachedMarketplace());
  const [fullRegistry, setDynamicRegistry] = useState<McpRegistryEntry[]>(() =>
    initialCache?.registry ?? selectMarketplaceRegistry(undefined, isTestModeEnabled()),
  );
  const dynamicRegistry = useMemo(() => disabledOfficial.size
    ? fullRegistry.filter(item => !disabledOfficial.has(item.id)) : fullRegistry, [disabledOfficial, fullRegistry]);
  const installedRegistry = useMemo(() => {
    const listedIds = new Set(fullRegistry.map(entry => entry.id));
    return [...fullRegistry, ...supportedMarketplaceEntries.filter(entry => !listedIds.has(entry.id))];
  }, [fullRegistry]);
  const [dynamicCategories, setDynamicCategories] = useState<ReadonlyArray<{ id: string; key: string; name_zh?: string; name_en?: string }>>(() =>
    initialCache ? buildCategoryOptions(initialCache.categories) : mcpCategories,
  );
  const activeCategory = activeTab === McpTab.Marketplace && dynamicCategories.some(category => category.id === selectedCategory)
    ? selectedCategory : 'all';
  const enabledCliIds = useSelector((state: RootState) =>
    cliConnectorIds.filter(id => !disabledOfficial.has(id)
      && state.skill.skills.some(skill => skill.id === id && skill.enabled)), shallowEqual);
  const enabledSkills = useMemo(() => new Set<string>(enabledCliIds), [enabledCliIds]);
  const installedCliIds: readonly string[] = useSelector((state: RootState) =>
    cliConnectorIds.filter(id => state.skill.skills.some(skill => skill.id === id && (skill.enabled || skill.connectorInstalled))), shallowEqual);
  const wecomEnabled = enabledSkills.has(WECOM_CONNECTOR_ID);
  const wecomCheck = cliChecks[WECOM_CONNECTOR_ID];
  const waitingForWecom = !wecomRecovery?.expired && (
    !wecomRecovery || Boolean(wecomRecoveryReadFailed) || (wecomEnabled
      ? wecomCheck?.connected === undefined || (wecomCheck.connected === false && Boolean(wecomCheck.requestId))
      : !skillsLoaded && !installedCliIds.includes(WECOM_CONNECTOR_ID))
  );
  useEffect(() => {
    setWecomCheckTimedOut(false);
    if (!waitingForWecom) return;
    const timer = window.setTimeout(() => setWecomCheckTimedOut(true), WECOM_CHECK_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [waitingForWecom, wecomRetryAttempt, accountGeneration]);
  const wecomNeedsRetry = waitingForWecom && (
    wecomCheckTimedOut || (wecomRecoveryReadFailed && !readingWecomRecovery) || (wecomEnabled && wecomCheck?.failed)
  );
  const retryWecomCheck = () => {
    setWecomCheckTimedOut(false);
    setWecomRetryAttempt(attempt => attempt + 1);
    void dispatch(readWecomRecovery());
    if (wecomEnabled) void dispatch(checkCliConnection({ id: WECOM_CONNECTOR_ID, force: true }));
  };
  const getRetryCheck = (entry: McpRegistryEntry) =>
    entry.id === WECOM_CONNECTOR_ID && wecomNeedsRetry ? retryWecomCheck : undefined;
  const needsWecomAuthorization = (entry: McpRegistryEntry) =>
    entry.id === WECOM_CONNECTOR_ID && wecomRecovery?.expired === true;
  const [isUpdatingCli, setIsUpdatingCli] = useState(false);
  const cliLoginActive = isCliConnectorId(connectingRegistryId);
  useEffect(() => {
    // Login verifies its own status. A CLI window returning focus must not
    // launch another round of background processes while either read is active.
    if (cliLoginActive) return;
    const refresh = () => {
      for (const id of enabledCliIds) void dispatch(checkCliConnection({ id }));
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [dispatch, enabledCliIds, cliLoginActive, accountGeneration]);
  useEffect(() => {
    let active = true;
    let read = 0;
    const refresh = async () => {
      const version = ++read;
      const skills = await skillService.loadSkills();
      if (active && version === read) {
        dispatch(setSkills(skills));
        setSkillsLoaded(true);
      }
    };
    const unsubscribe = skillService.onSkillsChanged(refresh);
    void refresh();
    return () => { active = false; unsubscribe(); };
  }, [dispatch, wecomRetryAttempt, accountGeneration]);
  const currentLanguage = i18nService.getLanguage();

  useEffect(() => {
    let isActive = true;
    const loadServers = async () => {
      const loaded = await mcpService.loadServers();
      if (!isActive) return;
      dispatch(setMcpServers(loaded));
      setServersLoaded(true);
    };
    loadServers();
    return () => { isActive = false; };
  }, [dispatch]);

  // Reads overlap (focus, sign-in, sign-out, background expiry); a read that
  // started earlier never overwrites one that started later.
  const oauthStatusReadRef = useRef(0);
  const refreshOAuthStates = useCallback(async () => {
    const read = ++oauthStatusReadRef.current;
    const states = await mcpService.oauthStatus();
    if (read !== oauthStatusReadRef.current) return;
    setOAuthStates(states);
    setOAuthStatusReady(true);
  }, []);

  useEffect(() => {
    return mcpService.onChanged(async () => {
      const loaded = await mcpService.loadServers();
      dispatch(setMcpServers(loaded));
      if (loaded.some(isOAuthRemoteServer)) {
        void refreshOAuthStates();
      }
    });
  }, [dispatch, refreshOAuthStates]);

  useEffect(() => {
    let isActive = true;
    const fetchMarketplace = async () => {
      const result = await mcpService.fetchMarketplace();
      if (!isActive) return;
      if (!result) return;
      setDynamicRegistry(result.registry);
      setDynamicCategories(buildCategoryOptions(result.categories));
    };
    fetchMarketplace();
    return () => { isActive = false; };
  }, []);

  // Re-read OAuth state whenever the set of OAuth servers (or their identity) changes.
  const oauthServerSignature = useMemo(
    () => servers
      .filter(isOAuthRemoteServer)
      .map(server => `${server.id}:${server.name}:${server.url ?? ''}:${server.enabled}`)
      .join('|'),
    [servers],
  );

  useEffect(() => {
    setOAuthStatusReady(false);
    if (!oauthServerSignature) {
      setOAuthStates({});
      return;
    }
    void refreshOAuthStates();
    return () => { oauthStatusReadRef.current += 1; };
  }, [oauthServerSignature, refreshOAuthStates]);

  // A token can expire or be revoked while the app is in the background, so read
  // the state again whenever the window regains focus. No polling: one read per
  // focus, and focus events during a read are skipped.
  useEffect(() => {
    if (!oauthServerSignature) return undefined;
    let reading = false;
    const handleFocus = () => {
      if (reading) return;
      reading = true;
      void refreshOAuthStates().finally(() => { reading = false; });
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [oauthServerSignature, refreshOAuthStates]);

  const installedRegistryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of servers) {
      if (s.registryId) ids.add(s.registryId);
    }
    return ids;
  }, [servers]);

  const getRegistryEntryDescription = useCallback((entry: McpRegistryEntry): string => {
    const remoteDescription = getRegistryEntryLocalizedDescription(entry, currentLanguage);
    if (remoteDescription) return remoteDescription;
    if (entry.descriptionKey) return i18nService.t(entry.descriptionKey);
    return '';
  }, [currentLanguage]);

  /** Marketplace entries may carry per-language names; `name` is the fallback. */
  const getRegistryEntryName = useCallback(
    (entry: McpRegistryEntry): string => getRegistryEntryDisplayName(entry, currentLanguage),
    [currentLanguage],
  );

  const getStdioCommandSummary = (command?: string, args?: string[]): string => {
    if (!command) return '';
    if (!args || args.length === 0) return command;
    return `${command} ${args[args.length - 1]}`;
  };

  const getRegistryEntryForServer = useCallback((server: McpServerConfig): McpRegistryEntry | undefined => {
    if (server.registryId) {
      return installedRegistry.find(entry => entry.id === server.registryId);
    }
    if (!server.isBuiltIn) return undefined;
    return installedRegistry.find((entry) => (
      entry.name.toLowerCase() === server.name.toLowerCase()
      && entry.transportType === server.transportType
      && entry.command === server.command
    ));
  }, [installedRegistry]);

  const getTransportSummary = (server: McpServerConfig): string => {
    if (server.transportType === 'stdio') {
      const parts = [server.command || ''];
      if (server.args && server.args.length > 0) {
        parts.push(server.args[0]);
        if (server.args.length > 1) parts.push('...');
      }
      return parts.join(' ');
    }
    return server.url || '';
  };

  const getLaunchStatusLabel = (server: McpServerConfig): string | null => {
    if (server.transportType !== 'stdio') return null;
    const command = (server.command || '').trim().toLowerCase();
    const isManagedCandidate = command === 'npx' || command === 'npx.cmd';
    if (!server.launchResolution && !isManagedCandidate) return null;
    const status = server.launchResolution?.status;
    if (server.runtimeConnection === McpManagedConnection.Connecting) return i18nService.t('mcpLaunchConnecting');
    if (server.runtimeConnection === McpManagedConnection.Connected) return i18nService.t('mcpLaunchConnected');
    if (!status) return i18nService.t('mcpLaunchPending');
    if (status === 'pending') return i18nService.t('mcpLaunchPending');
    if (status === 'installing') return i18nService.t('mcpLaunchInstalling');
    if (status === 'ready') return i18nService.t('mcpLaunchReady');
    if (status === 'failed') return i18nService.t('mcpLaunchFailed');
    if (status === 'unsupported') return i18nService.t('mcpLaunchUnsupported');
    return null;
  };

  const getLaunchStatusClass = (server: McpServerConfig): string => {
    const status = server.launchResolution?.status || 'pending';
    if (server.runtimeConnection === McpManagedConnection.Connecting) return LAUNCH_STATUS_COLORS.installing;
    if (status === 'ready' && server.runtimeConnection !== McpManagedConnection.Connected) return LAUNCH_STATUS_COLORS.pending;
    return LAUNCH_STATUS_COLORS[status] || LAUNCH_STATUS_COLORS.pending;
  };

  /**
   * A server stores the name it had when it was installed, in whatever language
   * was active then. For marketplace servers the registry entry is the live,
   * localized source, so it wins; hand-configured servers only have their own.
   */
  const getServerDisplayName = useCallback((server: McpServerConfig): string => {
    const registryEntry = getRegistryEntryForServer(server);
    if (registryEntry) {
      const registryName = getRegistryEntryName(registryEntry).trim();
      if (registryName) return registryName;
    }
    return server.name;
  }, [getRegistryEntryForServer, getRegistryEntryName]);

  const getInstalledDescription = useCallback((server: McpServerConfig): string => {
    const registryEntry = getRegistryEntryForServer(server);
    if (registryEntry) {
      const registryDescription = getRegistryEntryDescription(registryEntry).trim();
      if (registryDescription) return registryDescription;
    }
    const persistedDescription = server.description?.trim();
    if (persistedDescription) return persistedDescription;
    return getTransportSummary(server);
  }, [getRegistryEntryDescription, getRegistryEntryForServer]);

  const getServerIcon = useCallback(
    (server: McpServerConfig): string | undefined => getRegistryEntryForServer(server)?.icon,
    [getRegistryEntryForServer],
  );

  const installedItems = useMemo(
    () => buildInstalledMcpItems(servers, installedRegistry),
    [installedRegistry, servers],
  );

  const getRegistryGroupName = useCallback((item: RegistryGroupItem): string => {
    return item.registryEntry ? getRegistryEntryName(item.registryEntry) : item.registryId;
  }, [getRegistryEntryName]);

  const getRegistryGroupDescription = useCallback((item: RegistryGroupItem): string => {
    if (item.registryEntry) {
      const description = getRegistryEntryDescription(item.registryEntry).trim();
      if (description) return description;
    }
    return item.servers.map(server => server.description).filter(Boolean).join(' / ');
  }, [getRegistryEntryDescription]);

  const getRegistryGroupTransportType = (item: RegistryGroupItem): string | null => {
    const transportTypes = new Set(item.servers.map(server => server.transportType));
    if (transportTypes.size !== 1) return null;
    return transportTypes.values().next().value ?? null;
  };

  const getRegistryGroupSummary = (item: RegistryGroupItem): string => {
    const registryCommand = item.registryEntry?.command?.trim();
    if (registryCommand) {
      return item.registryEntry?.transportType === 'stdio'
        ? getStdioCommandSummary(registryCommand, item.registryEntry.defaultArgs)
        : registryCommand;
    }
    const summaries = new Set(item.servers.map(getTransportSummary).filter(Boolean));
    return summaries.size === 1 ? summaries.values().next().value ?? '' : '';
  };

  const filteredInstalled = useMemo(() => {
    const query = searchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!query) return installedItems;
    return installedItems.filter(item => {
      if (item.kind === 'server') {
        return getServerDisplayName(item.server).toLowerCase().includes(query)
          || item.server.name.toLowerCase().includes(query)
          || getInstalledDescription(item.server).toLowerCase().includes(query);
      }
      return getRegistryGroupName(item).toLowerCase().includes(query)
        || getRegistryGroupDescription(item).toLowerCase().includes(query)
        || item.servers.some(server =>
          server.name.toLowerCase().includes(query)
          || getInstalledDescription(server).toLowerCase().includes(query),
        );
    });
  }, [
    getInstalledDescription,
    getRegistryGroupDescription,
    getRegistryGroupName,
    getServerDisplayName,
    installedItems,
    searchQuery,
  ]);

  const registryForTab = activeTab === McpTab.Installed ? installedRegistry : dynamicRegistry;
  const filteredRegistry = useMemo(() => {
    const query = searchQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    let entries = activeCategory === 'all'
      ? registryForTab
      : registryForTab.filter(entry => entry.category === activeCategory);
    if (query) {
      entries = entries.filter(e =>
        getRegistryEntryName(e).toLowerCase().includes(query)
        || e.name.toLowerCase().includes(query)
        || getRegistryEntryDescription(e).toLowerCase().includes(query)
      );
    }
    return entries;
  }, [searchQuery, activeCategory, registryForTab, getRegistryEntryDescription, getRegistryEntryName]);

  const filteredCli = filteredRegistry.filter(entry => entry.transportType === 'skill' && installedCliIds.includes(entry.id));
  const teamCards = useMemo(() => activeTab === McpTab.Marketplace ? []
    : teamMcpCards(policy?.teamConnectors ?? [], teamInstalls, activeTab === McpTab.Installed, searchQuery),
  [activeTab, policy?.teamConnectors, teamInstalls, searchQuery]);
  const installedResultCount = filteredInstalled.length + filteredCli.length + (activeTab === McpTab.Installed ? teamCards.length : 0);
  const teamGrid = context && (
    <TeamMcpCards
      key={`${accountGeneration}:${context.enterpriseId}:${context.memberId}:${activeTab}`}
      cards={teamCards}
      update={(connector, enabled, apiKey, signal) => changeTeamMcp({
        enterpriseId: context.enterpriseId, memberId: context.memberId, connector, enabled, apiKey,
      }, signal)}
    />
  );

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) return undefined;
    const resultCount = activeTab === McpTab.Marketplace
      ? filteredRegistry.length
      : activeTab === McpTab.Team ? teamCards.length : installedResultCount;
    const timer = window.setTimeout(() => {
      reportMcpAction('search', {
        source: 'mcp_manager',
        activeTab,
        activeCategory,
        searchKeywordLength: query.length,
        resultCount,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    activeTab,
    activeCategory,
    installedResultCount,
    teamCards.length,
    filteredRegistry.length,
    searchQuery,
  ]);

  const handleToggleEnabled = async (serverId: string) => {
    const targetServer = servers.find(s => s.id === serverId);
    if (!targetServer) return;
    const registryEntry = getRegistryEntryForServer(targetServer);
    const targetEnabled = !targetServer.enabled;
    reportMcpAction('toggle_enabled', {
      source: 'mcp_manager',
      activeTab,
      targetEnabled,
      ...getServerAnalyticsParams(targetServer, registryEntry),
    });
    try {
      const updatedServers = await mcpService.setServerEnabled(serverId, targetEnabled);
      dispatch(setMcpServers(updatedServers));
      setActionError('');
      reportMcpAction('toggle_enabled_success', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'success',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpUpdateFailed'));
      reportMcpAction('toggle_enabled_failed', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'failed',
        errorCode: 'toggle_failed',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
  };

  const handleRetryLaunchResolution = async (serverId: string) => {
    const targetServer = servers.find(s => s.id === serverId);
    const registryEntry = targetServer ? getRegistryEntryForServer(targetServer) : undefined;
    setActionError('');
    if (targetServer) {
      reportMcpAction('launch_retry_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
    const result = await mcpService.retryLaunchResolution(serverId);
    if (!result.success) {
      setActionError(result.error || i18nService.t('mcpUpdateFailed'));
      if (targetServer) {
        reportMcpAction('launch_retry_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'launch_retry_failed',
          ...getServerAnalyticsParams(targetServer, registryEntry),
        });
      }
      return;
    }
    if (result.servers) {
      dispatch(setMcpServers(result.servers));
    }
    if (targetServer) {
      reportMcpAction('launch_retry_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getServerAnalyticsParams(targetServer, registryEntry),
      });
    }
  };

  const handleRequestDelete = (server: McpServerConfig) => {
    setActionError('');
    reportMcpAction('delete_confirm_open', {
      source: 'mcp_manager',
      activeTab,
      ...getServerAnalyticsParams(server, getRegistryEntryForServer(server)),
    });
    setPendingDelete({ kind: 'server', id: server.id, name: server.name, server });
  };

  const handleRequestDeleteRegistry = (
    registryId: string,
    name: string,
    registryServers: McpServerConfig[],
    registryEntry?: McpRegistryEntry,
  ) => {
    setActionError('');
    reportMcpAction('delete_confirm_open', {
      source: 'mcp_manager',
      activeTab,
      ...(registryEntry
        ? getRegistryAnalyticsParams(registryEntry)
        : { registryId, mcpName: name }),
    });
    setPendingDelete({
      kind: 'registryGroup',
      id: registryId,
      name,
      registryId,
      servers: registryServers,
      registryEntry,
    });
  };

  const handleCancelDelete = () => {
    if (isDeleting) return;
    if (pendingDelete) {
      reportMcpAction('delete_confirm_cancel', {
        source: 'mcp_manager',
        activeTab,
        ...(pendingDelete.kind === 'server'
          ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
          : pendingDelete.registryEntry
            ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
            : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
      });
    }
    setPendingDelete(null);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || isDeleting) return;
    setIsDeleting(true);
    setActionError('');
    const result = pendingDelete.kind === 'server'
      ? await mcpService.deleteServer(pendingDelete.id)
      : await mcpService.deleteByRegistryId(pendingDelete.registryId);
    if (!result.success) {
      setActionError(result.error || i18nService.t('mcpDeleteFailed'));
      setIsDeleting(false);
      reportMcpAction('delete_failed', {
        source: 'mcp_manager',
        activeTab,
        result: 'failed',
        errorCode: 'delete_failed',
        ...(pendingDelete.kind === 'server'
          ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
          : pendingDelete.registryEntry
            ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
            : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
      });
      return;
    }
    if (result.servers) {
      dispatch(setMcpServers(result.servers));
    }
    reportMcpAction('delete_success', {
      source: 'mcp_manager',
      activeTab,
      result: 'success',
      ...(pendingDelete.kind === 'server'
        ? getServerAnalyticsParams(pendingDelete.server, getRegistryEntryForServer(pendingDelete.server))
        : pendingDelete.registryEntry
          ? getRegistryAnalyticsParams(pendingDelete.registryEntry)
          : { registryId: pendingDelete.registryId, mcpName: pendingDelete.name }),
    });
    setIsDeleting(false);
    setPendingDelete(null);
  };

  const handleToggleRegistryEnabled = async (
    registryId: string,
    registryServers: McpServerConfig[],
    registryEntry?: McpRegistryEntry,
  ) => {
    const targetEnabled = !registryServers.some(server => server.enabled);
    reportMcpAction('toggle_enabled', {
      source: 'mcp_manager',
      activeTab,
      targetEnabled,
      ...(registryEntry
        ? getRegistryAnalyticsParams(registryEntry)
        : { registryId, mcpName: registryId }),
    });
    try {
      const updatedServers = await mcpService.setRegistryEnabled(registryId, targetEnabled);
      dispatch(setMcpServers(updatedServers));
      setActionError('');
      reportMcpAction('toggle_enabled_success', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'success',
        ...(registryEntry
          ? getRegistryAnalyticsParams(registryEntry)
          : { registryId, mcpName: registryId }),
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpUpdateFailed'));
      reportMcpAction('toggle_enabled_failed', {
        source: 'mcp_manager',
        activeTab,
        targetEnabled,
        result: 'failed',
        errorCode: 'toggle_failed',
        ...(registryEntry
          ? getRegistryAnalyticsParams(registryEntry)
          : { registryId, mcpName: registryId }),
      });
    }
  };

  const handleOpenEditForm = (server: McpServerConfig) => {
    if (server.registryId === NeteaseMail.RegistryId) { setIsMailConnectionOpen(true); return; }
    reportMcpAction('edit_open', {
      source: 'mcp_manager',
      activeTab,
      ...getServerAnalyticsParams(server, getRegistryEntryForServer(server)),
    });
    setEditingServer(server);
    setInstallingRegistry(getRegistryEntryForServer(server) ?? null);
    setIsFormOpen(true);
  };

  /**
   * Edit and delete are rare next to enabling, so they live behind the menu.
   * The menu hangs off one server's card, so the labels stay bare verbs — the
   * object is already on screen.
   */
  const buildServerMenuItems = (server: McpServerConfig): CardOverflowMenuItem[] => [
    {
      key: 'edit',
      label: i18nService.t('edit'),
      icon: <EditIcon className="h-3.5 w-3.5" />,
      onSelect: () => handleOpenEditForm(server),
    },
    ...(getOAuthPhase(server) === OAuthPhase.SignedIn
      ? [{
        key: 'oauth-sign-out',
        label: i18nService.t('mcpOAuthSignOut'),
        icon: <ArrowRightStartOnRectangleIcon className="h-3.5 w-3.5" />,
        onSelect: () => { void handleOAuthSignOut(server); },
      }]
      : []),
    {
      key: 'delete',
      label: i18nService.t('delete'),
      icon: <TrashIcon className="h-3.5 w-3.5" />,
      destructive: true,
      onSelect: () => handleRequestDelete(server),
    },
  ];

  /**
   * OpenClaw runs the OAuth flow (browser + loopback callback) and stores the
   * token; the gateway picks it up on the next request without a restart.
   */
  const handleOAuthSignIn = async (server: McpServerConfig) => {
    if (signingInServerId) return false;
    setActionError('');
    setSigningInServerId(server.id);
    try {
      const result = await mcpService.oauthLogin(server.id);
      if (!result.success && result.code !== McpOAuthErrorCode.Cancelled) {
        const messageKey = OAUTH_ERROR_MESSAGE_KEYS[result.code];
        setActionError(messageKey
          ? i18nService.t(messageKey)
          : `${i18nService.t('mcpOAuthSignInFailed')}${result.error ? `: ${result.error}` : ''}`);
      }
      return result.success;
    } finally {
      setSigningInServerId(null);
      await refreshOAuthStates();
    }
  };

  const handleOAuthCancel = (server: McpServerConfig) => {
    void mcpService.oauthCancel(server.id);
  };

  const handleOAuthSignOut = async (server: McpServerConfig) => {
    setActionError('');
    const result = await mcpService.oauthLogout(server.id);
    if (!result.success) {
      setActionError(result.code === McpOAuthErrorCode.ServerNotLoaded
        ? i18nService.t('mcpOAuthSignOutServerNotLoaded')
        : `${i18nService.t('mcpOAuthSignOutFailed')}${result.error ? `: ${result.error}` : ''}`);
    }
    await refreshOAuthStates();
  };

  const handleInstallFromRegistry = (entry: McpRegistryEntry) => {
    if (entry.oauthProvider === McpManagedProvider.NeteaseMail) {
      setDetailTarget(null);
      setIsMailConnectionOpen(true);
      return;
    }
    reportMcpAction('marketplace_install_open', {
      source: 'mcp_manager',
      activeTab,
      activeCategory,
      ...getRegistryAnalyticsParams(entry),
    });
    if (isOAuthRegistryEntry(entry)) {
      void handleInstallOAuthRegistryEntry(entry);
      return;
    }
    setEditingServer(null);
    setInstallingRegistry(entry);
    setIsFormOpen(true);
  };

  /**
   * An OAuth connector has nothing to fill in, so it installs in one click and
   * its card then offers Sign in, like a hand-added OAuth server.
   */
  const handleInstallOAuthRegistryEntry = async (entry: McpRegistryEntry) => {
    setActionError('');
    const name = (entry.id === 'notion-oauth' || entry.id === 'connector-github') && servers.some(server => server.name === entry.name)
      ? entry.name + ' (OAuth)' : entry.name;
    if (servers.some(server => server.name === name)) {
      setActionError(i18nService.t('mcpNameExists'));
      return;
    }
    const built = buildOAuthRegistryInstallData(entry, {
      name,
      description: getRegistryEntryDescription(entry),
    });
    if (!built.ok) {
      setActionError(i18nService.t('mcpTokenTemplateInvalid'));
      return;
    }
    const analyticsParams = { source: 'mcp_manager', activeTab, ...getFormAnalyticsParams(built.data, entry) };
    reportMcpAction('create_submit', analyticsParams);
    setConnectingRegistryId(entry.id);
    try {
      const result = await mcpService.createServer(built.data);
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpCreateFailed'));
        reportMcpAction('create_failed', { ...analyticsParams, result: 'failed', errorCode: 'create_failed' });
        return;
      }
      if (result.servers) dispatch(setMcpServers(result.servers));
      reportMcpAction('create_success', { ...analyticsParams, result: 'success' });
      return result.servers?.find(server => server.registryId === entry.id);
    } finally {
      setConnectingRegistryId(null);
    }
  };

  const openConnectorChat = (entry: McpRegistryEntry, prompt: string) => {
    setDetailTarget(null);
    const detail = entry.transportType === 'skill' ? { text: prompt, skillId: entry.id }
      : i18nService.t('mcpUseConnector').replace('{name}', getRegistryEntryName(entry)) + '\n' + prompt;
    window.dispatchEvent(new CustomEvent('app:ask-ai', { detail }));
  };

  const connectQichachaEntry = async (entry: McpRegistryEntry, example?: string) => {
    if (connectionAttempt.current) return;
    const attempt = { cancelled: false, serverId: entry.id };
    connectionAttempt.current = attempt;
    setActionError('');
    setConnectingRegistryId(entry.id);
    const analytics = { source: 'mcp_manager', activeTab, activeCategory, ...getRegistryAnalyticsParams(entry) };
    reportMcpAction('marketplace_install_open', analytics);
    try {
      const result = await mcpService.connectQichacha();
      if (result.servers) dispatch(setMcpServers(result.servers));
      if (attempt.cancelled) return;
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpQichachaConnectFailed'));
        reportMcpAction('qichacha_connect_failed', { ...analytics, result: 'failed', errorCode: 'qichacha_connect_failed' });
        return;
      }
      reportMcpAction('qichacha_connect_success', { ...analytics, result: 'success' });
      const confirmed = Object.fromEntries((result.servers ?? [])
        .filter(server => server.registryId === entry.id && isOAuthRemoteServer(server))
        .map(server => [server.id, McpOAuthState.Authorized]));
      setOAuthStates(previous => ({ ...previous, ...confirmed }));
      void refreshOAuthStates();
      if (example && !attempt.cancelled) openConnectorChat(entry, example);
    } finally {
      connectionAttempt.current = null;
      setConnectingRegistryId(null);
    }
  };

  const connectOAuthEntry = async (entry: McpRegistryEntry, example?: string, existingServer?: McpServerConfig) => {
    if (connectionAttempt.current) {
      setActionError(i18nService.t('mcpConnectionInProgress'));
      return;
    }
    const attempt: { cancelled: boolean; serverId?: string; cliId?: string } = { cancelled: false };
    connectionAttempt.current = attempt;
    setActionError('');
    try {
      let server = existingServer ?? servers.find(item => item.registryId === entry.id);
      if (!server) server = await handleInstallOAuthRegistryEntry(entry);
      if (!server || attempt.cancelled) return;
      if (!server.enabled) {
        const updated = await mcpService.setServerEnabled(server.id, true);
        dispatch(setMcpServers(updated));
        server = updated.find(item => item.registryId === entry.id);
        if (!server?.enabled || attempt.cancelled) return;
      }
      attempt.serverId = server.id;
      const signedIn = getOAuthPhase(server) === OAuthPhase.SignedIn;
      if (entry.id === McpManagedProvider.Pkulaw) {
        setConnectingRegistryId(entry.id);
        const cancelled = () => attempt.cancelled;
        let status = signedIn ? await mcpService.waitForToolStatus(server.id, cancelled) : McpToolStatus.RequiresAuthorization;
        if (cancelled()) return;
        if (status === McpToolStatus.RequiresAuthorization) {
          if (!await handleOAuthSignIn(server) || cancelled()) return;
          status = await mcpService.waitForToolStatus(server.id, cancelled);
        }
        if (cancelled()) return;
        setPkulawTools({ id: server.id, status });
        if (status !== McpToolStatus.Ready) {
          setActionError(i18nService.t(status === McpToolStatus.RequiresAuthorization ? 'mcpPkulawAccessDenied' : 'mcpToolsUnavailable'));
          return;
        }
      } else if (!signedIn && !await handleOAuthSignIn(server)) {
        return;
      }
      if (example && !attempt.cancelled) {
        openConnectorChat(entry, example);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpOAuthSignInFailed'));
    } finally {
      connectionAttempt.current = null;
      if (entry.id === McpManagedProvider.Pkulaw) setConnectingRegistryId(null);
    }
  };

  const connectCliEntry = async (entry: McpRegistryEntry, example?: string, restartInstall = false) => {
    if (!isCliConnectorId(entry.id)) return;
    if (connectionAttempt.current) {
      setActionError(i18nService.t('mcpConnectionInProgress'));
      return;
    }
    const attempt = { cancelled: false, cliId: entry.id };
    connectionAttempt.current = attempt;
    setConnectingRegistryId(entry.id);
    setActionError('');
    let unsubscribe: (() => void) | undefined;
    try {
      const guided = entry.id === 'baidu-drive';
      if (!guided) {
        setCliProgress({ id: entry.id, stage: CliConnectStage.Preparing });
        unsubscribe = window.electron.mcp.onCliConnectProgress(progress => {
          if (!attempt.cancelled && progress.id === entry.id) setCliProgress(progress);
        });
        if (entry.id === WECOM_CONNECTOR_ID) {
          setDetailTarget({ kind: 'marketplace', entryId: entry.id });
        } else {
          setDetailTarget(null);
        }
        await window.electron.mcp.connectCli(entry.id, restartInstall);
        if (attempt.cancelled) return;
        if (entry.id === WECOM_CONNECTOR_ID) {
          setDetailTarget(null);
          void dispatch(readWecomRecovery());
        }
      }
      if (attempt.cancelled) return;
      const skills = await skillService.setSkillEnabled(entry.id, true);
      if (!skills.some(skill => skill.id === entry.id && skill.enabled)) throw new Error(i18nService.t('mcpCreateFailed'));
      dispatch(setSkills(skills));
      if (attempt.cancelled) return;
      if (!guided) dispatch(cliLoginVerified({ id: entry.id, checkedAt: Date.now() }));
      if (entry.id === WECOM_CONNECTOR_ID && wecomRecovery?.expired) {
        const task = wecomRecovery.tasks[wecomRecovery.tasks.length - 1];
        if (task) await onReturnToTask?.(task.sessionId);
        return;
      }
      const prompt = example || (guided ? i18nService.t('mcpBaiduLoginPrompt') : '');
      if (prompt) {
        openConnectorChat(entry, prompt);
      }
    } catch (error) {
      if (!attempt.cancelled) setActionError(error instanceof Error ? error.message : i18nService.t('mcpOAuthSignInFailed'));
    } finally {
      unsubscribe?.();
      if (connectionAttempt.current === attempt) {
        setCliProgress(null);
        connectionAttempt.current = null;
        setConnectingRegistryId(null);
      }
    }
  };

  const updateCliEnabled = async (id: string, enabled: boolean, options?: { disconnectConnector: boolean }) => {
    setIsUpdatingCli(true);
    setActionError('');
    try {
      const skills = await skillService.setSkillEnabled(id, enabled, options);
      dispatch(setSkills(skills));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : i18nService.t('mcpUpdateFailed'));
    } finally {
      setIsUpdatingCli(false);
    }
  };

  const handleCloseForm = () => {
    reportMcpAction('form_close', {
      source: 'mcp_manager',
      activeTab,
      mode: editingServer ? 'edit' : installingRegistry ? 'marketplace_install' : 'create',
      ...(editingServer
        ? getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer))
        : installingRegistry
          ? getRegistryAnalyticsParams(installingRegistry)
          : {}),
    });
    setIsFormOpen(false);
    setEditingServer(null);
    setInstallingRegistry(null);
  };

  const formAllowed = installingRegistry
    ? !disabledOfficial.has(installingRegistry.id)
    : editingServer ? !disabledOfficial.has(editingServer.registryId ?? '') : allowCustom;
  useEffect(() => {
    if (isFormOpen && !formAllowed) {
      setIsFormOpen(false);
      setInstallingRegistry(null);
      setEditingServer(null);
    }
    if (disabledOfficial.has(NeteaseMail.RegistryId)) setIsMailConnectionOpen(false);
  }, [disabledOfficial, formAllowed, isFormOpen]);

  const handleSaveForm = async (data: McpServerFormData) => {
    if (!formAllowed) return;
    setActionError('');
    if (editingServer && editingServer.id) {
      reportMcpAction('edit_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
        ...getFormAnalyticsParams(data, installingRegistry),
      });
      const result = await mcpService.updateServer(editingServer.id, data);
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpUpdateFailed'));
        reportMcpAction('edit_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'edit_failed',
          ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
          ...getFormAnalyticsParams(data, installingRegistry),
        });
        return;
      }
      if (result.servers) {
        dispatch(setMcpServers(result.servers));
      }
      reportMcpAction('edit_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getServerAnalyticsParams(editingServer, getRegistryEntryForServer(editingServer)),
        ...getFormAnalyticsParams(data, installingRegistry),
      });
    } else {
      const isRegistryInstall = installingRegistry !== null;
      reportMcpAction('create_submit', {
        source: 'mcp_manager',
        activeTab,
        ...getFormAnalyticsParams(data, installingRegistry),
      });
      const result = await mcpService.createServer(data);
      if (!result.success) {
        setActionError(result.error || i18nService.t('mcpCreateFailed'));
        reportMcpAction('create_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'create_failed',
          ...getFormAnalyticsParams(data, installingRegistry),
        });
        return;
      }
      if (result.servers) {
        dispatch(setMcpServers(result.servers));
      }
      reportMcpAction('create_success', {
        source: 'mcp_manager',
        activeTab,
        result: 'success',
        ...getFormAnalyticsParams(data, installingRegistry),
      });
      // A hand-added server lands in Installed, so go show it. Installing from
      // the marketplace leaves the user where they were browsing.
      if (!isRegistryInstall) setActiveTab(McpTab.Installed);
    }
    handleCloseForm();
  };

  const handleImportJsonServers = async (
    list: McpServerFormData[],
  ): Promise<{ success: boolean; error?: string }> => {
    setActionError('');
    reportMcpAction('json_import_submit', {
      source: 'mcp_manager',
      activeTab,
      serverCount: list.length,
    });
    let latestServers: McpServerConfig[] | undefined;
    for (const data of list) {
      const result = await mcpService.createServer(data);
      if (!result.success) {
        // Keep the servers created before the failure visible in the UI.
        if (latestServers) dispatch(setMcpServers(latestServers));
        reportMcpAction('json_import_failed', {
          source: 'mcp_manager',
          activeTab,
          result: 'failed',
          errorCode: 'json_import_failed',
          serverCount: list.length,
        });
        return {
          success: false,
          error: `${data.name}: ${result.error || i18nService.t('mcpCreateFailed')}`,
        };
      }
      latestServers = result.servers ?? latestServers;
    }
    if (latestServers) dispatch(setMcpServers(latestServers));
    reportMcpAction('json_import_success', {
      source: 'mcp_manager',
      activeTab,
      result: 'success',
      serverCount: list.length,
    });
    setActiveTab(McpTab.Installed);
    handleCloseForm();
    return { success: true };
  };

  const handleOpenCreateForm = () => {
    if (!allowCustom) return;
    reportMcpAction('custom_create_open', {
      source: 'mcp_manager',
      activeTab,
    });
    setEditingServer(null);
    setInstallingRegistry(null);
    setIsFormOpen(true);
  };

  const existingNames = useMemo(() => servers.map(s => s.name), [servers]);

  const getCategoryLabel = (entry: McpRegistryEntry): string => {
    const category = dynamicCategories.find(item => item.id === entry.category);
    if (category) {
      const localized = currentLanguage === 'zh' ? category.name_zh : category.name_en;
      if (localized) return localized;
      if (category.key) return i18nService.t(category.key);
    }
    return entry.categoryKey ? i18nService.t(entry.categoryKey) : entry.category;
  };

  const openServerDetail = (server: McpServerConfig) => {
    if (server.registryId === NeteaseMail.RegistryId) { setIsMailConnectionOpen(true); return; }
    const entry = getRegistryEntryForServer(server);
    if (entry && isOAuthRegistryEntry(entry) && isOAuthRemoteServer(server)) {
      openMarketplaceDetail(entry);
      return;
    }
    reportMcpAction('open_detail', {
      source: 'mcp_manager',
      activeTab,
      ...getServerAnalyticsParams(server, getRegistryEntryForServer(server)),
    });
    setDetailTarget({ kind: 'server', id: server.id });
  };

  const openRegistryGroupDetail = (item: RegistryGroupItem) => {
    reportMcpAction('open_detail', {
      source: 'mcp_manager',
      activeTab,
      registryId: item.registryId,
    });
    setDetailTarget({ kind: 'registryGroup', registryId: item.registryId });
  };

  const openMarketplaceDetail = (entry: McpRegistryEntry) => {
    reportMcpAction('open_detail', {
      source: 'mcp_manager',
      activeTab,
      activeCategory,
      ...getRegistryAnalyticsParams(entry),
    });
    setActionError('');
    if (entry.oauthProvider === McpManagedProvider.NeteaseMail) {
      setIsMailConnectionOpen(true);
      return;
    }
    setDetailTarget({ kind: 'marketplace', entryId: entry.id });
  };

  const closeDetail = () => setDetailTarget(null);

  const getOAuthPhase = (server: McpServerConfig): OAuthPhase | null => {
    if (!isOAuthRemoteServer(server)) return null;
    if (signingInServerId === server.id) return OAuthPhase.SigningIn;
    // Disabled servers drop out of openclaw.json, so their sign-in cannot be read or
    // changed; don't wait for the next status read to stop offering Sign out.
    if (!server.enabled) return OAuthPhase.Unknown;
    const state = oauthStates[server.id];
    if (state === McpOAuthState.Authorized) return OAuthPhase.SignedIn;
    if (state === undefined || state === McpOAuthState.Unknown) return OAuthPhase.Unknown;
    return OAuthPhase.SignedOut;
  };

  const isCheckingConnection = (entry: McpRegistryEntry): boolean => {
    if (entry.transportType === 'skill' && isCliConnectorId(entry.id)) {
      if (entry.id === WECOM_CONNECTOR_ID) return waitingForWecom && !wecomNeedsRetry;
      if (!enabledSkills.has(entry.id)) return !skillsLoaded && !installedCliIds.includes(entry.id);
      const check = cliChecks[entry.id];
      return check?.connected === undefined || (check.connected === false && Boolean(check.requestId));
    }
    if (!isOAuthRegistryEntry(entry) && !isQichachaRegistryEntry(entry)) return false;
    const members = servers.filter(server => server.registryId === entry.id);
    if (!members.length) return !serversLoaded;
    if (members.some(server => server.enabled && isOAuthRemoteServer(server)
      && !oauthStatusReady && oauthStates[server.id] === undefined)) return true;
    return entry.id === McpManagedProvider.Pkulaw && Boolean(pkulawServerId) && pkulawTools?.id !== pkulawServerId;
  };

  const getConnectorTryAction = (entry: McpRegistryEntry, server?: McpServerConfig) => {
    if (isQichachaRegistryEntry(entry)) {
      const ready = QICHACHA_SERVICES.every(service => servers.some(member =>
        member.registryId === entry.id && member.name === 'qcc-' + service && member.enabled
        && member.url === getQichachaServiceUrl(service)
        && (member.auth === McpAuthMode.OAuth ? oauthStates[member.id] === McpOAuthState.Authorized
          : member.headers?.Authorization?.startsWith('Bearer '))));
      if (!ready) return undefined;
      return (example?: string) => openConnectorChat(entry, example ?? getRegistryEntryExamples(entry, currentLanguage)[0]);
    }
    const cli = entry.transportType === 'skill';
    if (entry.id === WECOM_CONNECTOR_ID && (waitingForWecom || wecomRecovery?.expired)) return undefined;
    const ready = cli ? isCliConnectorId(entry.id) && enabledSkills.has(entry.id) && cliChecks[entry.id]?.connected
      : server && getOAuthPhase(server) === OAuthPhase.SignedIn && (entry.id !== McpManagedProvider.Pkulaw || server.id === readyPkulawId);
    if (!ready) return undefined;
    return (example?: string) => {
      const prompt = example ?? getRegistryEntryExamples(entry, currentLanguage)[0]
        ?? i18nService.t('mcpTryConnectorPrompt');
      if (cli) openConnectorChat(entry, prompt);
      else void connectOAuthEntry(entry, prompt, server);
    };
  };

  // Offered once the first status read is back, even if it failed: it is then the only way in.
  const canOAuthSignIn = (server: McpServerConfig, phase: OAuthPhase | null): boolean =>
    server.enabled
    && oauthStatusReady
    && (phase === OAuthPhase.SignedOut || phase === OAuthPhase.Unknown);

  /**
   * Sign-in state in the card's facts strip. "Not authorized" is left out while
   * the Sign in capsule beside it already says so.
   */
  const renderOAuthBadge = (server: McpServerConfig, phase: OAuthPhase | null) => {
    if (!phase || phase === OAuthPhase.Unknown) return null;
    if (phase === OAuthPhase.SignedOut && canOAuthSignIn(server, phase)) return null;
    const badge = OAUTH_PHASE_BADGES[phase];
    return (
      <span className={`${OAUTH_BADGE_BASE_CLASS} ${badge.className}`}>
        {phase === OAuthPhase.SigningIn && <ArrowPathIcon className="h-3 w-3 animate-spin" />}
        {i18nService.t(badge.labelKey)}
      </span>
    );
  };

  /**
   * Sign in with the marketplace Qichacha entry's capsule and wording, so one
   * authorization pattern covers the page. Installed cards keep their header for
   * the toggle, so there it sits at the end of the facts strip; the detail dialog
   * puts it in its header action slot. While the browser step is pending it turns
   * into Cancel (the CLI can wait for minutes) without shifting the layout.
   */
  const renderOAuthAction = (
    server: McpServerConfig,
    phase: OAuthPhase | null,
    size: 'card' | 'cardHeader' | 'detail',
  ) => {
    if (server.registryId === NeteaseMail.RegistryId) return <button type="button" className={CARD_SECONDARY_PILL_CLASS} onClick={event => { event.stopPropagation(); setIsMailConnectionOpen(true); }}>{i18nService.t('neteaseMailConnect')}</button>;
    // Negative margins keep the action from increasing the compact facts row's height.
    const placement = size === 'card' ? 'ml-auto -my-1 ' : '';
    const isCardSize = size !== 'detail';
    // Distinct keys: swapping one element's classes would cross-fade the primary
    // fill into the grey Cancel capsule.
    if (phase === OAuthPhase.SigningIn) {
      return (
        <button
          key="oauth-cancel"
          type="button"
          onClick={(event) => { event.stopPropagation(); handleOAuthCancel(server); }}
          className={placement + (isCardSize ? CARD_SECONDARY_PILL_CLASS : DETAIL_SECONDARY_PILL_CLASS)}
        >
          {i18nService.t('cancel')}
        </button>
      );
    }
    if (!canOAuthSignIn(server, phase)) return null;
    return (
      <button
        key="oauth-sign-in"
        type="button"
        disabled={signingInServerId !== null}
        onClick={(event) => { event.stopPropagation(); void handleOAuthSignIn(server); }}
        className={placement + (isCardSize ? `${MCP_CARD_ACTION_CLASS} ${CARD_ACTION_REVEAL_CLASS}` : MCP_DETAIL_ACTION_CLASS)}
      >
        {i18nService.t('mcpOAuthSignIn')}
      </button>
    );
  };

  /**
   * A marketplace entry once installed: an OAuth connector keeps offering Sign in
   * until it is authorized, everything else just reads Installed.
   */
  const renderMarketplaceInstalledState = (entry: McpRegistryEntry, size: 'cardHeader' | 'detail') => {
    if (entry.oauthProvider === McpManagedProvider.NeteaseMail) return <button type="button" className={CARD_SECONDARY_PILL_CLASS} onClick={event => { event.stopPropagation(); setIsMailConnectionOpen(true); }}>{i18nService.t('neteaseMailConnect')}</button>;
    const oauthServer = isOAuthRegistryEntry(entry)
      ? servers.find(server => server.registryId === entry.id && isOAuthRemoteServer(server))
      : undefined;
    const oauthPhase = oauthServer ? getOAuthPhase(oauthServer) : null;
    const signInAction = oauthServer ? renderOAuthAction(oauthServer, oauthPhase, size) : null;
    if (signInAction) return signInAction;
    const label = i18nService.t(
      (isQichachaRegistryEntry(entry) && getConnectorTryAction(entry)) || oauthPhase === OAuthPhase.SignedIn ? 'mcpAuthorized' : 'mcpInstalled',
    );
    return size === 'cardHeader' ? (
      /* Installed is a fact, not an action — it stays quiet. */
      <span className={`inline-flex h-[26px] flex-shrink-0 items-center gap-1 px-1 ${MANAGEMENT_META_TEXT} text-muted`}>
        <CheckIcon className="h-3.5 w-3.5" />
        {label}
      </span>
    ) : (
      <span className={`inline-flex flex-shrink-0 items-center gap-1 ${MANAGEMENT_BODY_TEXT} text-muted`}>
        <CheckIcon className="h-4 w-4" />
        {label}
      </span>
    );
  };

  const getInstallActionLabel = (entry: McpRegistryEntry, isConnecting: boolean): string => {
    if (entry.oauthProvider === McpManagedProvider.NeteaseMail) return i18nService.t('neteaseMailConnect');
    if (isQichachaRegistryEntry(entry)) {
      return i18nService.t(isConnecting ? 'mcpQichachaConnecting' : 'mcpQichachaConnect');
    }
    return i18nService.t(isConnecting ? 'mcpInstalling' : 'mcpInstall');
  };

  /**
   * One installed/custom server card. Both tabs show the same object, so they
   * share a renderer instead of drifting apart.
   */
  const renderServerCard = (server: McpServerConfig) => {
    const launchStatusLabel = getLaunchStatusLabel(server);
    const oauthPhase = getOAuthPhase(server);
    const entry = getRegistryEntryForServer(server);
    const onTry = entry && getConnectorTryAction(entry, server);
    return (
      <McpCard
        key={server.id}
        title={getServerDisplayName(server)}
        description={getInstalledDescription(server)}
        icon={getServerIcon(server)}
        onOpenDetail={() => openServerDetail(server)}
        onTry={onTry}
        checking={entry && isCheckingConnection(entry)}
        actions={(
          <>
            <CardOverflowMenu
              className={CARD_ACTION_REVEAL_CLASS}
              items={buildServerMenuItems(server)}
            />
            {!server.isBuiltIn && (
              <span className={`shrink-0 whitespace-nowrap rounded bg-primary-muted px-1.5 py-0.5 ${MANAGEMENT_META_TEXT} font-medium text-primary`}>
                {i18nService.t('mcpCustom')}
              </span>
            )}
            <CardToggle
              isOn={server.enabled}
              label={i18nService.t(server.enabled ? 'disable' : 'enable')}
              onToggle={() => handleToggleEnabled(server.id)}
            />
          </>
        )}
        meta={(
          <>
            {!(onTry && oauthPhase === OAuthPhase.SignedIn) && renderOAuthBadge(server, oauthPhase)}
            {launchStatusLabel && (
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 font-medium ${getLaunchStatusClass(server)}`}
                title={server.launchResolution?.error || ''}
              >
                {launchStatusLabel}
              </span>
            )}
            {server.launchResolution?.status === 'failed' && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); handleRetryLaunchResolution(server.id); }}
                className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 font-medium text-primary transition-colors hover:bg-primary/10"
              >
                {i18nService.t('mcpLaunchRetry')}
              </button>
            )}
            {renderOAuthAction(server, oauthPhase, 'card')}
          </>
        )}
      />
    );
  };

  const DETAIL_FOOTER_BUTTON_CLASS =
    `inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 ${MANAGEMENT_BODY_TEXT} text-secondary transition-colors hover:bg-surface-raised hover:text-foreground`;

  const DETAIL_FOOTER_DESTRUCTIVE_CLASS =
    `inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 ${MANAGEMENT_BODY_TEXT} text-secondary transition-colors hover:bg-red-500/10 hover:text-red-500 dark:hover:text-red-400`;

  const renderDetailToggle = (isOn: boolean, onToggle: () => void) => (
    <div className="flex items-center gap-2.5">
      <span className={`${MANAGEMENT_BODY_TEXT} text-secondary`}>{i18nService.t('enable')}</span>
      <CardToggle
        isOn={isOn}
        label={i18nService.t(isOn ? 'disable' : 'enable')}
        onToggle={onToggle}
      />
    </div>
  );

  /** Keys only — values can hold secrets and detail is a read-only view. */
  const getKeyListValue = (record: Record<string, string> | undefined): string =>
    Object.keys(record ?? {}).join(', ');

  const renderServerDetail = (server: McpServerConfig) => {
    const registryEntry = getRegistryEntryForServer(server);
    const displayName = getServerDisplayName(server);
    const launchStatusLabel = getLaunchStatusLabel(server);
    const oauthPhase = getOAuthPhase(server);
    const stats: McpDetailStat[] = [
      {
        label: i18nService.t('mcpDetailStatus'),
        value: i18nService.t(server.enabled ? 'enabled' : 'disabled'),
      },
      { label: i18nService.t('mcpDetailTransport'), value: server.transportType },
      {
        label: i18nService.t('mcpDetailSource'),
        value: i18nService.t(server.isBuiltIn || server.registryId ? 'mcpSourceMarketplace' : 'mcpCustom'),
      },
      ...(oauthPhase && oauthPhase !== OAuthPhase.Unknown
        ? [{ label: i18nService.t('mcpDetailSignIn'), value: i18nService.t(OAUTH_PHASE_BADGES[oauthPhase].labelKey) }]
        : []),
    ];
    const info: McpDetailInfoRow[] = [];
    if (server.transportType === 'stdio' && server.command) {
      info.push({
        label: i18nService.t('mcpDetailCommand'),
        value: [server.command, ...(server.args ?? [])].join(' '),
        mono: true,
      });
    }
    // A connector with credentials may carry one in its URL; show the template instead.
    const connectorUrlTemplate = server.registryId && registryEntry?.connector?.tokenSchema
      ? registryEntry.connector.url
      : undefined;
    if (connectorUrlTemplate) {
      info.push({ label: i18nService.t('mcpDetailUrl'), value: connectorUrlTemplate, mono: true });
    } else if (server.url) {
      info.push({
        label: i18nService.t('mcpDetailUrl'),
        value: server.url,
        mono: true,
        onSelect: () => window.electron.shell.openExternal(server.url as string),
      });
    }
    const envKeys = getKeyListValue(server.env);
    if (envKeys) info.push({ label: i18nService.t('mcpDetailEnvKeys'), value: envKeys, mono: true });
    const headerKeys = getKeyListValue(server.headers);
    if (headerKeys) info.push({ label: i18nService.t('mcpDetailHeaders'), value: headerKeys, mono: true });
    if (oauthPhase) info.push({ label: i18nService.t('mcpAuthMode'), value: i18nService.t('mcpAuthOAuth') });
    if (server.toolFilter) {
      info.push({ label: i18nService.t('mcpDetailTools'), value: describeMcpToolFilter(server.toolFilter) });
    }
    if (launchStatusLabel) {
      info.push({
        label: i18nService.t('mcpDetailLaunch'),
        value: server.launchResolution?.error
          ? `${launchStatusLabel} · ${server.launchResolution.error}`
          : launchStatusLabel,
      });
    }
    info.push({ label: i18nService.t('mcpDetailId'), value: server.id, mono: true });

    return (
      <McpDetailModal
        title={displayName}
        subtitle={displayName === server.name ? undefined : server.name}
        icon={registryEntry?.icon}
        description={getInstalledDescription(server)}
        stats={stats}
        info={info}
        examples={registryEntry ? getRegistryEntryExamples(registryEntry, currentLanguage) : undefined}
        onClose={closeDetail}
        action={renderOAuthAction(server, oauthPhase, 'detail')}
        footer={(
          <>
            {renderDetailToggle(server.enabled, () => handleToggleEnabled(server.id))}
            <div className="flex items-center gap-1">
              {oauthPhase === OAuthPhase.SignedIn && (
                <button
                  type="button"
                  onClick={() => { void handleOAuthSignOut(server); }}
                  className={DETAIL_FOOTER_BUTTON_CLASS}
                >
                  <ArrowRightStartOnRectangleIcon className="h-4 w-4" />
                  {i18nService.t('mcpOAuthSignOut')}
                </button>
              )}
              <button
                type="button"
                onClick={() => { closeDetail(); handleOpenEditForm(server); }}
                className={DETAIL_FOOTER_BUTTON_CLASS}
              >
                <EditIcon className="h-4 w-4" />
                {i18nService.t('edit')}
              </button>
              <button
                type="button"
                onClick={() => { closeDetail(); handleRequestDelete(server); }}
                className={DETAIL_FOOTER_DESTRUCTIVE_CLASS}
              >
                <TrashIcon className="h-4 w-4" />
                {i18nService.t('delete')}
              </button>
            </div>
          </>
        )}
      />
    );
  };

  const renderRegistryGroupDetail = (item: RegistryGroupItem) => {
    const groupName = getRegistryGroupName(item);
    const groupTransportType = getRegistryGroupTransportType(item);
    const groupEnabled = item.servers.some(server => server.enabled);
    const stats: McpDetailStat[] = [
      {
        label: i18nService.t('mcpDetailStatus'),
        value: i18nService.t(groupEnabled ? 'enabled' : 'disabled'),
      },
      ...(groupTransportType
        ? [{ label: i18nService.t('mcpDetailTransport'), value: groupTransportType }]
        : []),
      { label: i18nService.t('mcpDetailServers'), value: String(item.servers.length) },
    ];
    const info: McpDetailInfoRow[] = [];
    const groupSummary = getRegistryGroupSummary(item);
    if (groupSummary) {
      info.push({ label: i18nService.t('mcpDetailCommand'), value: groupSummary, mono: true });
    }
    info.push({
      label: i18nService.t('mcpDetailIncluded'),
      value: item.servers.map(server => server.name).join(', '),
    });
    info.push({ label: i18nService.t('mcpDetailId'), value: item.registryId, mono: true });

    return (
      <McpDetailModal
        title={groupName}
        icon={item.registryEntry?.icon}
        description={getRegistryGroupDescription(item)}
        stats={stats}
        info={info}
        onClose={closeDetail}
        footer={(
          <>
            {renderDetailToggle(groupEnabled, () => handleToggleRegistryEnabled(
              item.registryId,
              item.servers,
              item.registryEntry,
            ))}
            <button
              type="button"
              onClick={() => {
                closeDetail();
                handleRequestDeleteRegistry(item.registryId, groupName, item.servers, item.registryEntry);
              }}
              className={DETAIL_FOOTER_DESTRUCTIVE_CLASS}
            >
              <TrashIcon className="h-4 w-4" />
              {i18nService.t('mcpUninstall')}
            </button>
          </>
        )}
      />
    );
  };

  const installedCli = installedRegistry.filter(entry => entry.transportType === 'skill' && installedCliIds.includes(entry.id));
  const progressEntry = cliProgress && installedRegistry.find(entry => entry.id === cliProgress.id);
  const cliProgressMessage = cliProgress && i18nService.t(CLI_PROGRESS_LABELS[cliProgress.stage])
    .replace('{name}', progressEntry ? getRegistryEntryName(progressEntry) : cliProgress.id);

  const renderMarketplaceDetail = (entry: McpRegistryEntry) => {
    const isInstalled = installedRegistryIds.has(entry.id);
    const isConnecting = connectingRegistryId === entry.id;
    const installedServers = servers.filter(server => server.registryId === entry.id);
    if (isQichachaRegistryEntry(entry)) {
      const name = getRegistryEntryName(entry);
      return (
        <ConnectorDialog
          title={name} icon={entry.icon} description={getRegistryEntryDescription(entry)}
          examples={getRegistryEntryExamples(entry, currentLanguage)}
          busy={isConnecting} error={actionError} canDisconnect={isInstalled}
          checking={isCheckingConnection(entry)}
          onTry={getConnectorTryAction(entry)} onConnect={example => void connectQichachaEntry(entry, example)}
          waitingLabel={i18nService.t('mcpQichachaWaiting')}
          onDisconnect={() => {
            closeDetail();
            handleRequestDeleteRegistry(entry.id, name, installedServers, entry);
          }}
          onCancel={cancelConnectionAttempt}
          onClose={() => {
            cancelConnectionAttempt();
            setActionError('');
            closeDetail();
          }}
        />
      );
    }
    if (entry.transportType === 'skill' || isOAuthRegistryEntry(entry)) {
      const cli = entry.transportType === 'skill';
      const server = installedServers.find(isOAuthRemoteServer);
      const authorized = Boolean(server && getOAuthPhase(server) === OAuthPhase.SignedIn);
      const toolStatus = entry.id === McpManagedProvider.Pkulaw && authorized && pkulawTools?.id === server?.id
        ? pkulawTools?.status : undefined;
      const needsPkulawLogin = toolStatus === McpToolStatus.RequiresAuthorization;
      return (
        <ConnectorDialog
          title={getRegistryEntryName(entry)}
          icon={entry.icon}
          description={getRegistryEntryDescription(entry)}
          examples={getRegistryEntryExamples(entry, currentLanguage) ?? []}
          key={entry.id}
          onRestartInstall={entry.id === WECOM_CONNECTOR_ID ? () => void connectCliEntry(entry, undefined, true) : undefined}
          reauthorize={needsWecomAuthorization(entry)}
          onRetryCheck={getRetryCheck(entry)}
          connectLabel={needsPkulawLogin ? i18nService.t('mcpReauthorize')
            : entry.id === 'baidu-drive' ? i18nService.t('mcpConnectInChat') : undefined}
          statusLabel={needsPkulawLogin ? i18nService.t('mcpPkulawReauthorizeHint')
            : toolStatus === McpToolStatus.Connecting ? i18nService.t('mcpCheckingConnection')
            : toolStatus === McpToolStatus.Unavailable ? i18nService.t('mcpAuthorizedToolsUnavailable') : undefined}
          waitingLabel={entry.id === McpManagedProvider.Pkulaw && isConnecting && !signingInServerId ? i18nService.t('mcpCheckingConnection')
            : cliProgress?.id === entry.id && cliProgressMessage ? cliProgressMessage
            : entry.id === 'connector-github' ? i18nService.t('mcpGitHubWaiting') : undefined}
          onManageRepositories={entry.id === 'connector-github' && server ? () => {
            void window.electron.mcp.manageGitHubRepositories(server.id).catch((err: Error) => setActionError(err.message));
          } : undefined}
          canDisconnect={cli ? installedCliIds.includes(entry.id) : authorized}
          disconnectHint={cli ? i18nService.t('mcpDisconnectSkillHint') : undefined}
          onTry={getConnectorTryAction(entry, server)}
          checking={isCheckingConnection(entry)}
          busy={isConnecting || Boolean(server && signingInServerId === server.id)}
          error={actionError}
          onConnect={example => { if (cli) void connectCliEntry(entry, example); else void connectOAuthEntry(entry, example, server); }}
          onDisconnect={() => { if (cli) void updateCliEnabled(entry.id, false, { disconnectConnector: true }); else if (server) void handleOAuthSignOut(server); }}
          onCancel={cancelConnectionAttempt}
          onClose={() => {
            if (!cliProgress || cliProgress.id === entry.id) cancelConnectionAttempt();
            setActionError('');
            closeDetail();
          }}
        />
      );
    }
    const requiredKeyCount = getRegistryEntryRequiredKeyCount(entry);
    const tokenFields = entry.connector?.tokenSchema?.fields ?? [];
    const getTokenFieldLabels = (required: boolean): string => tokenFields
      .filter(field => field.required === required)
      .map(field => pickMcpConnectorText(currentLanguage, field.label, field.label_en))
      .join(', ');
    const stats: McpDetailStat[] = [
      { label: i18nService.t('mcpDetailCategory'), value: getCategoryLabel(entry) },
      { label: i18nService.t('mcpDetailTransport'), value: entry.transportType },
      ...(requiredKeyCount > 0
        ? [{
          label: i18nService.t('mcpDetailRequiredKeys'),
          value: String(requiredKeyCount),
        }]
        : []),
    ];
    const info: McpDetailInfoRow[] = [];
    const command = getStdioCommandSummary(entry.command, entry.defaultArgs);
    if (entry.connector?.url) {
      info.push({ label: i18nService.t('mcpDetailUrl'), value: entry.connector.url, mono: true });
      if (isOAuthRegistryEntry(entry)) {
        info.push({ label: i18nService.t('mcpAuthMode'), value: i18nService.t('mcpAuthOAuth') });
      }
      const requiredFieldLabels = getTokenFieldLabels(true);
      if (requiredFieldLabels) info.push({ label: i18nService.t('mcpDetailRequiredKeys'), value: requiredFieldLabels });
      const optionalFieldLabels = getTokenFieldLabels(false);
      if (optionalFieldLabels) info.push({ label: i18nService.t('mcpDetailOptionalKeys'), value: optionalFieldLabels });
    } else if (command) {
      info.push({
        label: i18nService.t(entry.transportType === 'stdio' ? 'mcpDetailCommand' : 'mcpDetailUrl'),
        value: entry.transportType === 'stdio'
          ? [entry.command, ...(entry.defaultArgs ?? [])].join(' ')
          : command,
        mono: true,
      });
    }
    if (entry.requiredEnvKeys && entry.requiredEnvKeys.length > 0) {
      info.push({
        label: i18nService.t('mcpDetailRequiredKeys'),
        value: entry.requiredEnvKeys.join(', '),
        mono: true,
      });
    }
    if (entry.optionalEnvKeys && entry.optionalEnvKeys.length > 0) {
      info.push({
        label: i18nService.t('mcpDetailOptionalKeys'),
        value: entry.optionalEnvKeys.join(', '),
        mono: true,
      });
    }
    info.push({ label: i18nService.t('mcpDetailId'), value: entry.id, mono: true });

    return (
      <McpDetailModal
        title={getRegistryEntryName(entry)}
        icon={entry.icon}
        description={getRegistryEntryDescription(entry)}
        stats={stats}
        info={info}
        examples={getRegistryEntryExamples(entry, currentLanguage)}
        onClose={closeDetail}
        action={isInstalled ? renderMarketplaceInstalledState(entry, 'detail') : (
          <button
            type="button"
            onClick={() => {
              // One-click installs stay in the dialog so its header can offer Sign in next.
              if (!isOAuthRegistryEntry(entry)) closeDetail();
              handleInstallFromRegistry(entry);
            }}
            disabled={isConnecting}
            className={MCP_DETAIL_ACTION_CLASS}
          >
            {getInstallActionLabel(entry, isConnecting)}
          </button>
        )}
        footer={isInstalled && installedServers.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              closeDetail();
              handleRequestDeleteRegistry(
                entry.id,
                getRegistryEntryName(entry),
                installedServers,
                entry,
              );
            }}
            className={DETAIL_FOOTER_DESTRUCTIVE_CLASS}
          >
            <TrashIcon className="h-4 w-4" />
            {i18nService.t('mcpUninstall')}
          </button>
        ) : undefined}
      />
    );
  };

  const detailRegistryId = detailTarget?.kind === 'server'
    ? servers.find(s => s.id === detailTarget.id)?.registryId
    : detailTarget?.kind === 'registryGroup' ? detailTarget.registryId : detailTarget?.entryId;
  const detailRestricted = !!detailRegistryId && disabledOfficial.has(detailRegistryId);
  useEffect(() => {
    if (detailRestricted) setDetailTarget(null);
  }, [detailRestricted]);

  /** The dialog reads live state by id, so toggling inside it stays in sync. */
  const renderDetailModal = () => {
    if (!detailTarget || detailRestricted) return null;
    if (detailTarget.kind === 'server') {
      const server = servers.find(item => item.id === detailTarget.id);
      return server ? renderServerDetail(server) : null;
    }
    if (detailTarget.kind === 'registryGroup') {
      const group = installedItems.find(
        (item): item is RegistryGroupItem =>
          item.kind === 'registryGroup' && item.registryId === detailTarget.registryId,
      );
      if (group?.registryEntry && isQichachaRegistryEntry(group.registryEntry)) return renderMarketplaceDetail(group.registryEntry);
      return group ? renderRegistryGroupDetail(group) : null;
    }
    const entry = registryForTab.find(item => item.id === detailTarget.entryId);
    return entry ? renderMarketplaceDetail(entry) : null;
  };

  return (
    <div className="relative space-y-4">
      {actionError && (
        <ErrorMessage
          message={actionError}
          onClose={() => setActionError('')}
        />
      )}

      {/* Marketplace controls */}
      <div
        data-skin-management-toolbar="true"
        className="sticky top-0 z-10 space-y-3 bg-background pb-2"
      >
        <ManagementSearchHeader description={i18nService.t('mcpDescription')}>
          <div className="management-search-header__search relative min-w-0">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" />
            <input
              type="text"
              placeholder={i18nService.t('searchMcpServers')}
              aria-label={i18nService.t('searchMcpServers')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-9 w-full pl-9 pr-8 text-sm rounded-xl bg-surface text-foreground placeholder-secondary border border-border focus:outline-none focus:ring-2 focus:ring-primary"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={i18nService.t('clearSearch')}
                onClick={() => {
                  reportMcpAction('clear_search', {
                    source: 'mcp_manager',
                    activeTab,
                    activeCategory,
                    searchKeywordLength: searchQuery.trim().length,
                    resultCount: activeTab === McpTab.Marketplace
                      ? filteredRegistry.length
                      : activeTab === McpTab.Team ? teamCards.length : installedResultCount,
                  });
                  setSearchQuery('');
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-secondary hover:text-primary transition-colors"
              >
                <XCircleIconSolid className="h-4 w-4" />
              </button>
            )}
          </div>
          {allowCustom && (
            <button
              type="button"
              onClick={handleOpenCreateForm}
              className="h-9 px-3.5 text-sm font-medium whitespace-nowrap rounded-xl transition-colors bg-action text-action-foreground hover:bg-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-surface flex shrink-0 items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <PlusIcon className="h-5 w-5" aria-hidden="true" />
              <span>{i18nService.t('mcpAddServer')}</span>
            </button>
          )}
        </ManagementSearchHeader>
        <ContextCleanupBanner className="mb-3" />

        <div className="flex min-w-0 items-center overflow-x-auto overflow-y-hidden whitespace-nowrap border-b border-border">
          {mcpTabsForTeam(teamCount).map(tab => {
            const selected = activeTab === tab;
            const count = tab === McpTab.Marketplace ? dynamicRegistry.length
              : tab === McpTab.Team ? teamCount : installedItems.length + installedCli.length + teamInstalls.length;
            return (
              <button
                key={tab}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  if (selected) return;
                  reportMcpAction('tab_change', { source: 'mcp_manager', activeTab, targetTab: tab });
                  setActiveTab(tab);
                }}
                className={`relative px-2.5 pb-2.5 pt-0.5 ${MANAGEMENT_TITLE_TEXT} font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 ${selected ? 'text-foreground' : 'text-secondary hover:text-foreground'}`}
              >
                {i18nService.t(MCP_TAB_LABEL_KEYS[tab])}
                {count > 0 && (
                  <span className={`ml-1.5 rounded-full bg-surface-raised px-1.5 py-0.5 ${MANAGEMENT_META_TEXT} font-medium text-secondary`}>
                    {count}
                  </span>
                )}
                {selected && <span aria-hidden="true" className="absolute bottom-0 inset-x-0 h-0.5 rounded-full bg-foreground" />}
              </button>
            );
          })}
        </div>

        {activeTab === McpTab.Marketplace && (
          <div role="group" aria-label={i18nService.t('mcpDetailCategory')} className="flex flex-wrap items-center gap-2 py-1">
            {dynamicCategories.map(category => (
              <button
                key={category.id}
                type="button"
                aria-pressed={activeCategory === category.id}
                onClick={() => {
                  reportMcpAction('category_change', {
                    source: 'mcp_manager',
                    activeTab,
                    activeCategory,
                    targetCategory: category.id,
                    resultCount: filteredRegistry.length,
                  });
                  setSelectedCategory(category.id);
                }}
                className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 ${
                  activeCategory === category.id
                    ? 'bg-surface-raised font-semibold text-foreground'
                    : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                }`}
              >
                {(currentLanguage === 'zh' ? category.name_zh : category.name_en)
                  || (category.key ? i18nService.t(category.key) : category.id)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="[container-type:inline-size]">
      {activeTab === McpTab.Team && (
        <div className={CONNECTOR_GRID_CLASS}>
          {teamCards.length ? teamGrid : (
            <div className="col-span-full py-12 text-center text-sm text-secondary">
              {i18nService.t('noMcpServersAvailable')}
            </div>
          )}
        </div>
      )}

      {/* ── Tab: Installed ──────────────────────────────── */}
      {activeTab === McpTab.Installed && (
        installedResultCount === 0 ? (
          searchQuery.trim() ? (
            <div className="py-12 text-center text-sm text-secondary">
              {i18nService.t('mcpNoInstalledServers')}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center">
              <p className="mb-3 text-sm text-secondary">
                {i18nService.t('mcpInstalledEmptyHint')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    reportMcpAction('tab_change', {
                      source: 'mcp_manager',
                      activeTab,
                      targetTab: McpTab.Marketplace,
                    });
                    setActiveTab(McpTab.Marketplace);
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-surface-raised"
                >
                  {i18nService.t('mcpInstalledEmptyMarket')}
                </button>
                {allowCustom && (
                  <button
                    type="button"
                    onClick={handleOpenCreateForm}
                    className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-surface-raised"
                  >
                    <PlusCircleIcon className="h-3.5 w-3.5 text-secondary" />
                    {i18nService.t('mcpAddServer')}
                  </button>
                )}
              </div>
            </div>
          )
        ) : (
          <div className={CONNECTOR_GRID_CLASS}>
            {teamGrid}
            {filteredCli.map(entry => {
              if (disabledOfficial.has(entry.id)) {
                return <McpCard key={entry.id} title={getRegistryEntryName(entry)} icon={entry.icon}
                  description={i18nService.t('mcpTeamRestricted')} />;
              }
              const enabled = enabledSkills.has(entry.id);
              return (
                <McpCard key={entry.id} title={getRegistryEntryName(entry)} icon={entry.icon}
                  description={getRegistryEntryDescription(entry)} onOpenDetail={() => openMarketplaceDetail(entry)}
                  onReauthorize={needsWecomAuthorization(entry) ? () => void connectCliEntry(entry) : undefined}
                  onTry={getConnectorTryAction(entry)}
                  onRetryCheck={getRetryCheck(entry)}
                  checking={isCheckingConnection(entry)}
                  actions={(
                    <CardToggle
                      isOn={enabled}
                      label={i18nService.t(enabled ? 'disable' : 'enable')}
                      disabled={isUpdatingCli || connectingRegistryId === entry.id}
                      onToggle={() => void updateCliEnabled(entry.id, !enabled)}
                    />
                  )}
                />
              );
            })}
            {filteredInstalled.map((item) => {
              const registryId = item.kind === 'registryGroup' ? item.registryId : item.server.registryId;
              if (registryId && disabledOfficial.has(registryId)) {
                const group = item.kind === 'registryGroup';
                return (
                  <McpCard key={item.id}
                    title={group ? getRegistryGroupName(item) : getServerDisplayName(item.server)}
                    icon={group ? item.registryEntry?.icon : getServerIcon(item.server)}
                    description={i18nService.t('mcpTeamRestricted')}
                    actions={(
                      <button type="button" className="text-xs text-secondary hover:text-foreground"
                        onClick={() => group
                          ? handleRequestDeleteRegistry(item.registryId, getRegistryGroupName(item), item.servers, item.registryEntry)
                          : handleRequestDelete(item.server)}>
                        {i18nService.t('mcpUninstall')}
                      </button>
                    )}
                  />
                );
              }
              if (item.kind === 'registryGroup') {
                const groupName = getRegistryGroupName(item);
                const groupDescription = getRegistryGroupDescription(item);
                const groupTransportType = getRegistryGroupTransportType(item);
                const groupEnabled = item.servers.some(server => server.enabled);
                return (
                  <McpCard
                    key={item.id}
                    title={groupName}
                    description={groupDescription}
                    icon={item.registryEntry?.icon}
                    onOpenDetail={() => openRegistryGroupDetail(item)}
                    actions={(
                      <>
                        <CardOverflowMenu
                          className={CARD_ACTION_REVEAL_CLASS}
                          items={[{
                            key: 'uninstall',
                            label: i18nService.t('mcpUninstall'),
                            icon: <TrashIcon className="h-3.5 w-3.5" />,
                            destructive: true,
                            onSelect: () => handleRequestDeleteRegistry(
                              item.registryId,
                              groupName,
                              item.servers,
                              item.registryEntry,
                            ),
                          }]}
                        />
                        <CardToggle
                          isOn={groupEnabled}
                          label={i18nService.t(groupEnabled ? 'disable' : 'enable')}
                          onToggle={() => handleToggleRegistryEnabled(
                            item.registryId,
                            item.servers,
                            item.registryEntry,
                          )}
                        />
                      </>
                    )}
                    meta={(
                      <>
                        {groupTransportType && (
                          <span className={TRANSPORT_BADGE_CLASS}>
                            {groupTransportType}
                          </span>
                        )}
                        <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 font-medium">
                          {i18nService.t('mcpServersCount').replace('{count}', String(item.servers.length))}
                        </span>
                      </>
                    )}
                  />
                );
              }
              return renderServerCard(item.server);
            })}
          </div>
        )
      )}

      {/* ── Tab: Marketplace ────────────────────────────── */}
      {activeTab === McpTab.Marketplace && (
        <div>
          <div className={CONNECTOR_GRID_CLASS}>
            {filteredRegistry.length === 0 ? (
              <div className="col-span-full text-center py-12 text-sm text-secondary">
                {i18nService.t('noMcpServersAvailable')}
              </div>
            ) : (
              filteredRegistry.map((entry) => {
                const isInstalled = entry.transportType === 'skill' ? installedCliIds.includes(entry.id) : installedRegistryIds.has(entry.id);
                const server = servers.find(item => item.registryId === entry.id);
                const onTry = getConnectorTryAction(entry, server);
                const checking = isCheckingConnection(entry);
                const onRetryCheck = getRetryCheck(entry);
                return (
                  <McpCard
                    key={entry.id}
                    title={getRegistryEntryName(entry)}
                    description={getRegistryEntryDescription(entry)}
                    icon={entry.icon}
                    onOpenDetail={() => openMarketplaceDetail(entry)}
                    onReauthorize={needsWecomAuthorization(entry) ? () => void connectCliEntry(entry) : undefined}
                    onTry={onTry}
                    checking={checking}
                    onRetryCheck={onRetryCheck}
                    actions={onTry || onRetryCheck || checking || needsWecomAuthorization(entry) ? undefined : isInstalled && entry.transportType !== 'skill' && !isOAuthRegistryEntry(entry) && !isQichachaRegistryEntry(entry) ? (
                      <CheckIcon aria-label={i18nService.t('mcpInstalled')} className="h-4 w-4 text-secondary" />
                    ) : (
                      <span aria-hidden="true" className="rounded-md bg-surface-raised p-1 text-secondary">
                        <PlusIcon className="h-4 w-4" />
                      </span>
                    )}
                  />
                );
              })
            )}
          </div>
        </div>
      )}

      </div>

      {renderDetailModal()}
      {isMailConnectionOpen && (
        <NeteaseMailConnectionDialog
          onClose={() => setIsMailConnectionOpen(false)}
          onExample={example => {
            setIsMailConnectionOpen(false);
            openConnectorChat(neteaseMailEntry, example);
          }}
        />
      )}
      {cliProgressMessage && cliProgress?.id !== WECOM_CONNECTOR_ID && createPortal(
        <Toast placement={ToastPlacement.Top} message={cliProgressMessage}
          closeLabel={i18nService.t('mcpCancelConnection')} onClose={cancelConnectionAttempt}
          icon={<span aria-hidden="true" className="h-[18px] w-[18px] shrink-0 rounded-full border-[3px] border-[#ffe1d6]/35 border-r-[#ffe1d6] border-t-[#ffd6c9] motion-safe:animate-spin" />} />,
        document.body,
      )}

      {/* Delete confirmation modal */}
      {pendingDelete && (
        <Modal onClose={handleCancelDelete} overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60" className="w-full max-w-sm mx-4 rounded-2xl bg-surface border border-border shadow-2xl p-5">
            <div className="text-lg font-semibold text-foreground">
              {pendingDelete.kind === 'registryGroup'
                ? i18nService.t('mcpUninstall')
                : i18nService.t('deleteMcpServer')}
            </div>
            <p className="mt-2 text-sm text-secondary">
              {(pendingDelete.kind === 'registryGroup'
                ? i18nService.t('mcpRegistryDeleteConfirm')
                : i18nService.t('mcpDeleteConfirm')).replace('{name}', pendingDelete.name)}
            </p>
            {actionError && (
              <div className="mt-3 text-xs text-red-500">
                {actionError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCancelDelete}
                disabled={isDeleting}
                className="px-3 py-1.5 text-xs rounded-lg border border-border text-secondary hover:bg-surface-raised transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="px-3 py-1.5 text-xs rounded-lg bg-red-500 text-white hover:bg-red-600 dark:bg-red-500 dark:hover:bg-red-400 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {i18nService.t('confirmDelete')}
              </button>
            </div>
        </Modal>
      )}

      {/* Edit / Registry-install form modal */}
      <McpServerFormModal
        isOpen={isFormOpen && formAllowed}
        server={editingServer}
        registryEntry={installingRegistry}
        existingNames={existingNames}
        onClose={handleCloseForm}
        onSave={handleSaveForm}
        onImportJson={allowCustom ? handleImportJsonServers : undefined}
      />
    </div>
  );
};

export default McpManager;
