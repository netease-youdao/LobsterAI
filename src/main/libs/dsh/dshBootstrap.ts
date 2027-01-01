// Main-process orchestration hub for DeepSeek Harness (DSH) as LobsterAI's
// primary agent runtime.
//
// Owns:
// - Pre-boot offline OpenClaw -> DSH v2 migration (`runLegacyOpenClawMigration`)
// - `DshHostManager` (App-Owned Profile, process supervision, local callback bridge)
// - `DshRuntimeAdapter` (`CoworkRuntime` over DSH Typert WS/HTTP)
// - `LobsterMemoryService` (`<userData>/workspaces/<agentId>/` + FTS5)
// - `LobsterScheduler` (SQLite-backed scheduled tasks -> DSH turns + IM delivery)
// - `McpOAuthManager` (encrypted Remote MCP OAuth 2.1 PKCE token manager)
// - `DshChannelsBridge` (retained IM platforms via `@lobsterai/dsh-channels`)
// - Shared DSH plugin workbench (embedded and standalone)
import type Database from 'better-sqlite3';
import { app, BrowserWindow, safeStorage, session, sharedTexture } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

import {
  IpcChannel as ScheduledTaskIpc,
} from '../../../scheduledTask/constants';
import type {
  ScheduledTask,
  ScheduledTaskRunEvent,
  ScheduledTaskStatusEvent,
} from '../../../scheduledTask/types';
import { AgentId } from '../../../shared/agent/constants';
import { type CleanupCapabilityKind } from '../../../shared/contextCleanup/constants';
import {
  CoworkIpcChannel,
  CoworkSessionSource,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';
import {
  DSH_HOST_PID_FILENAME,
  DSH_PDF_DARKLINE_SEARCH_DIRS_ENV,
  DSH_PERMISSION_PRESET_KV_KEY,
  DSH_PROFILE_DIR_NAME,
  DSH_SESSION_ID_PREFIX,
  DshHostIpc,
  DshHostPhase,
  DshOpsAction,
  type DshPermissionPreset,
  type DshProgressiveCapability,
  parseDshPermissionPreset,
  WORKSPACES_DIR_NAME,
} from '../../../shared/dshEngine/hostConstants';
import { DshProfileRecoveryState, isAutomaticBaseMode } from '../../../shared/dshEngine/pluginRecovery';
import {
  type SessionExtensionCatalogSnapshot,
  SessionExtensionIpc,
} from '../../../shared/dshEngine/sessionExtensions';
import { WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import { McpIpcChannel, McpToolStatus } from '../../../shared/mcp/constants';
import { MigrationV2Status } from '../../../shared/migration/constants';
import {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
} from '../../../shared/openclawEngine/constants';
import { OpenClawRepairStage } from '../../../shared/openclawEngine/repair';
import { CoworkSideChatStore } from '../../coworkSideChatStore';
import type { CoworkForkSessionOptions, CoworkSession, CoworkStore } from '../../coworkStore';
import { getLanguage, t } from '../../i18n';
import {
  type DshChannelInstanceConfig,
  DshChannelsBridge,
  filterRetainedChannelInstances,
} from '../../im/dshChannelsBridge';
import type { ResolveActiveImScheduleDelivery } from '../../im/imScheduledDelivery';
import type { ResolvePopoScheduleGroup } from '../../im/popoScheduledDelivery';
import { listEnrichedPlugins } from '../../ipcHandlers/dshHost/handlers';
import {
  decodePlainOrBase64McpOAuthToken,
  type McpOAuthFetch,
  McpOAuthManager,
  McpOAuthRefreshScheduler,
} from '../../mcp/mcpOAuthManager';
import { LobsterMemoryService } from '../../memory/lobsterMemoryService';
import {
  cleanupLegacyExperimentalDsh,
  type CleanupLegacyExperimentalDshResult,
  ExperimentalDshCleanupStatus,
} from '../../migration/legacyExperimentalDshCleanup';
import {
  backfillLegacyMcpOAuthTokensFromBackup,
  backfillLegacyScheduledTasksFromBackup,
  backfillLegacyTavilyFromBackup,
  backfillLegacyUserMemories,
  cleanupLegacyDreamingPromotions,
  cleanupLegacyOpenClawDisposableCaches,
  type LegacyOpenClawMigrationResult,
  runLegacyOpenClawMigration,
} from '../../migration/legacyOpenClawMigrator';
import { backfillLegacySessionsToDshAsync } from '../../migration/legacySessionSeeder';
import { prepareArchivedLegacyTranscripts } from '../../migration/legacyTranscriptArchive';
import type { AutomationOwnershipPort } from '../../remote/automationOwnership';
import { getDbMutationToken, hasTableCached, prepareCached } from '../../remote/sqliteStmtCache';
import {
  LobsterScheduler,
  type LobsterSchedulerRunResult,
} from '../../scheduledTask/lobsterScheduler';
import {
  cleanupScheduledTaskStorage,
  ScheduledTaskCleanupMode,
} from '../../scheduledTask/scheduledTaskStorage';
import {
  DshExternalSessionSync,
  type DshExternalSyncCoworkStorePort,
} from '../agentEngine/dshExternalSessionSync';
import {
  type DshCoworkStorePort,
  type DshModelSelection,
  DshRuntimeAdapter,
} from '../agentEngine/dshRuntimeAdapter';
import { assertAgentSettingsLocalWriteAllowed } from '../agentSettingsConversation/runtime';
import type { CoworkAttachmentStageService } from '../attachments/coworkAttachmentStageService';
import { BrowserAnnotationAssetStore } from '../browserAnnotationAssetStore';
import {
  ensureElectronNodeShim,
  getCachedUserShellPath,
  getElectronNodeRuntimePath,
  getFallbackCommonShellPaths,
  resolveUserShellPathAsync,
  seedUserShellPathCache,
} from '../coworkUtil';
import {
  clearDshCleanShutdownMarker,
  reapOrphanedDshRuntimes,
  writeDshCleanShutdownMarker,
} from '../dshOrphanReaper';
import { resolveDshBundledGitBinDir } from '../dshRuntime';
import type { LobsterHostIpcServer } from '../hostIpcServer';
import {
  detectLoopbackBlock,
  isSocketBufferError,
  type LoopbackBlockCheck,
  LoopbackSelfTestOutcome,
  SOCKET_BUFFER_ERROR,
} from '../loopbackSelfTest';
import { appendPythonRuntimeToEnv } from '../pythonRuntime';
import { logSocketPressure } from '../windowsSocketDiagnostics';
import { isWebuiChatEnabled } from './chatSurface';
import { officialCuaEnabled, prepareCuaExperiment } from './cuaExperiment';
import { CuaPresentation } from './cuaPresentation';
import { CuaSettings } from './cuaSettings';
import { probeWindowsAdapter } from './cuaWindowsAdapter';
import { createConfigBatch } from './dshConfigRetry';
import { DshDelegatedMemoryRecorder } from './dshDelegatedMemoryRecorder';
import { DshDelegatedRunPromoter } from './dshDelegatedRunPromoter';
import {
  type ApprovalAllowRulePort,
  type HostToolProvider,
  wireDshHostBridge,
} from './dshHostBridgeWiring';
import {
  type DshBridgeDeliveryWitnessHandler,
  type DshBridgeWebSearchHandler,
  type DshChildEnvAdditions,
  type DshHostAgentSpec,
  DshHostBootTimeoutError,
  DshHostManager,
  type DshHostStatus,
  type DshHostWebAccessPolicy,
  type DshWorkspaceSessionRef,
  resolveBundledDshPaths,
} from './dshHostManager';
import { classifyMcpTools, type DshMcpToolHealth } from './dshMcpToolStatus';
import { resolveInitialDshPermissionPreset } from './dshPermissionPresetStorage';
import type { DshNodeToolchain } from './dshProfileManager';
import { profileRecoveryDirectory } from './dshProfileRecovery';
import {
  buildDshMcpServerSpecs,
  buildDshProvidersPayload,
  type LobsterMcpServerRecord,
  type LobsterProviderConfig,
} from './dshProviderSync';
import { executeDshScheduledTask } from './dshScheduledTurn';
import { DshSideChatManager, type DshSideChatTurnFinishedEvent } from './dshSideChatManager';
import { DshSubagentSessions } from './dshSubagentSessions';
import { findExternalAssistant, readExternalStreamRows } from './dshTranscriptPageRows';
import { DshWorkbench } from './dshWorkbench';
import { type ExternalUsageTicket, externalUserBefore, pendingExternalUsage } from './externalTurnUsage';
import { LocalDshSessionBindingStore } from './localDshSessionBindingStore';
import {
  isPendingMessageEditDshSession,
  LocalDshSessionDeletions,
} from './localDshSessionDeletions';
import { SessionExtensionRegistry } from './sessionExtensionRegistry';
import { WorkbenchEditorLinks } from './workbenchEditorLinks';

export interface DshCompatEngineStatus {
  phase: OpenClawEnginePhase;
  channelsUnavailable?: boolean;
  version: string;
  profileRecovery?: DshProfileRecoveryState;
  message?: string;
  progress?: number;
  errorCode?: OpenClawEngineErrorCode;
  canRetry?: boolean;
}

export interface DshBootstrapSyncInput {
  providers: Record<string, LobsterProviderConfig>;
  modelAuthProxyUrl?: string | null;
  modelAuthProxySecret?: string | null;
  virtualAliases?: Record<string, { provider: string; model: string }>;
  mcpServers: LobsterMcpServerRecord[];
  skillsPolicy: {
    enabledIds?: string[] | null;
    disabledIds?: string[];
    extraDirs?: string[];
    skillsDir?: string;
    bundledDir?: string;
    bundledIds?: string[];
    modelHiddenIds?: string[];
  };
  memoryEnabled?: boolean;
  webAccessPolicy?: DshHostWebAccessPolicy;
  agents?: DshHostAgentSpec[];
  imInstances?: Array<{
    platform: string;
    instanceId?: string;
    enabled?: boolean;
    agentId?: string;
    cwd?: string;
    config?: Record<string, unknown>;
  }>;
}

export type DshInitialConfigSyncFn = () => Promise<{ success?: boolean } | boolean | void>;

export interface DshBootstrapSyncOptions {
  reason?: string;
  /** Prevent replay after quitting or an account transition. */
  isCurrent?: () => boolean;
  /**
   * Startup fast path: await only turn-critical in-memory syncs and local MCP
   * registration, then run remote SSE MCP handshakes, OAuth MCP token refresh,
   * and IM channel connections asynchronously in the background.
   */
  deferExternalSync?: boolean;
  /** Skip `syncDynamicHostTools()` when the caller just ran it immediately prior. */
  skipHostToolsSync?: boolean;
  waitForMcpServerId?: string;
}

export interface DshBootstrapStartOptions {
  /**
   * Optional initial config sync (providers, MCP, skills, agents, IM channels)
   * executed before startup completes and before scheduled tasks begin firing.
   */
  syncInitialConfig?: DshInitialConfigSyncFn;
}

export interface DshBootstrapOptions {
  cuaAccount?: () => string;
  resolvePopoScheduleGroup?: ResolvePopoScheduleGroup;
  resolveActiveImScheduleDelivery?: ResolveActiveImScheduleDelivery;
  userDataDir: string;
  db: Database.Database;
  skillsDir: string;
  emailConfigDir?: string;
  coworkStore: DshCoworkStorePort & AutomationOwnershipPort & {
    sessionExists?: CoworkStore['sessionExists'];
    createSession?: CoworkStore['createSession'];
    addExternalMessage?: DshExternalSyncCoworkStorePort['addMessage'];
    updateExternalSession?: DshExternalSyncCoworkStorePort['updateSession'];
    hasStoredMessage?: CoworkStore['hasStoredMessage'];
    suppressLegacyDshReimport?: CoworkStore['suppressLegacyDshReimport'];
    getMaxMessageTimestamp?: CoworkStore['getMaxMessageTimestamp'];
    getAgent?: CoworkStore['getAgent'];
    listAgents?: CoworkStore['listAgents'];
    forkSession?: (options: CoworkForkSessionOptions) => CoworkSession;
    prepareScheduledTaskSession?: CoworkStore['prepareScheduledTaskSession'];
    getScheduledRunSummary?: CoworkStore['getScheduledRunSummary'];
    evictLocalSessions?: CoworkStore['evictLocalSessions'];
  };
  reconcileSession?: (sessionId: string) => Promise<boolean>;
  getDefaultCwd: (agentId?: string) => string;
  getSystemPrompt?: () => string | undefined;
  getMemoryEnabled?: () => boolean;
  waitForMcpConnections?: (signal: AbortSignal) => Promise<void>;
  resolveModelSelection?: (
    sessionId: string,
    override?: string | null,
    thinkingLevelOverride?: string | null,
    persistPresetBinding?: boolean | (() => void),
    clearStoredModel?: boolean,
  ) => Promise<DshModelSelection | null> | DshModelSelection | null;
  resolveAllowedSkillIds?: (
    sessionId: string,
    agentId: string,
    optionSkillIds?: string[],
  ) => string[] | null;
  resolveAgentHostCapabilities?: (agentId: string) => DshProgressiveCapability[];
  onCapabilityUsed?: (event: { kind: CleanupCapabilityKind; itemId: string }) => void;
  allowRules?: ApprovalAllowRulePort;
  toolProviders?: HostToolProvider[];
  webSearchHandler?: DshBridgeWebSearchHandler;
  deliveryWitnessHandler?: DshBridgeDeliveryWitnessHandler;
  instanceId?: string;
  ecosystemWindowTitle?: string;
  mcpOAuthFetcher?: McpOAuthFetch;
  onMcpOAuthNeedsReauth?: (serverIds: string[]) => void;
  onStatusChange?: (status: DshCompatEngineStatus, hostStatus: DshHostStatus) => void;
  onSideChatTurnFinished?: (event: DshSideChatTurnFinishedEvent) => void;
  onRegisterExternalTurnUsage?: (params: {
    traceId: string;
    coworkSessionId: string;
    userMessage: string;
    title?: string;
  }) => void;
  onSettleExternalTurnUsage?: (ticket: ExternalUsageTicket) => Promise<void> | undefined;
  /** Optional runtime/bundle path override (useful in tests). */
  runtimePaths?: {
    runtimeDir: string;
    hostBundleDir: string;
    channelsBundleDir: string | null;
  };
  /** Optional Node/Electron executable override (useful in tests). */
  executablePath?: string;
  /** Pass through to DshHostManager when spawning plain Node in tests. */
  skipElectronRunAsNode?: boolean;
  /** Optional boot timeout override for DshHostManager. */
  bootTimeoutMs?: number;
  /** Optional platform override (useful in tests). */
  platform?: NodeJS.Platform;
  /** Optional loopback firewall block detector override (useful in tests). */
  detectLoopbackBlock?: () => Promise<LoopbackBlockCheck>;
  /** Shared main-process IPC server (Named Pipe / UDS) for `/dsh-bridge/*`. */
  hostIpcServer?: LobsterHostIpcServer;
  attachmentStageService?: CoworkAttachmentStageService;
}

export interface SingleFlightAsyncTracker<T> {
  getInFlight(): Promise<T> | null;
  run(factory: () => Promise<T>, options?: { force?: boolean }): Promise<T>;
}

/**
 * Tracks a single in-flight async operation (such as main-process DSH engine
 * bootstrap/retry), clearing the tracked reference as soon as the exact
 * derived `.finally()` promise settles (fulfilled or rejected).
 *
 * Passing `force: true` bypasses any prior in-flight promise and replaces it
 * with the newer attempt so concurrent waiters join the retry and an earlier
 * attempt settling later never clears the newer reference.
 */
export function createSingleFlightAsyncTracker<T>(): SingleFlightAsyncTracker<T> {
  let activePromise: Promise<T> | null = null;
  return {
    getInFlight: () => activePromise,
    run(factory: () => Promise<T>, options?: { force?: boolean }): Promise<T> {
      if (!options?.force && activePromise) {
        return activePromise;
      }
      let inner: Promise<T>;
      try {
        inner = factory();
      } catch (error) {
        return Promise.reject(error);
      }
      const pending = inner.finally(() => {
        if (activePromise === pending) {
          activePromise = null;
        }
      });
      activePromise = pending;
      return pending;
    },
  };
}

/**
 * Run the pure-offline 6-step OpenClaw -> DSH v2 migrator before SQLite is
 * opened by the app store, ensuring clean snapshot, archival, and rollback.
 */
export { cleanupLegacyOpenClawDisposableCaches };

export async function runDeferredLegacyExperimentalDshCleanup(options: {
  userDataDir: string;
  db: Database.Database;
}): Promise<CleanupLegacyExperimentalDshResult> {
  const result = await cleanupLegacyExperimentalDsh({
    userDataDir: options.userDataDir,
    kv: createSqliteKvStoragePort(options.db),
  });
  if (result.status === ExperimentalDshCleanupStatus.Completed) {
    if (
      result.removedRoutes.length > 0
      || result.clearedDefaultProfiles.length > 0
      || result.writerLockRemoved
    ) {
      console.log(
        `[MigrationV2] legacy experimental DSH cleanup completed: removedRoutes=${result.removedRoutes.join(',') || 'none'} clearedDefaults=${result.clearedDefaultProfiles.join(',') || 'none'} cleanedFiles=${result.cleanedFiles.length} writerLockRemoved=${result.writerLockRemoved}`,
      );
    }
  } else if (
    result.status === ExperimentalDshCleanupStatus.RetryScheduled
    || result.status === ExperimentalDshCleanupStatus.PartialGaveUp
  ) {
    console.warn(
      `[MigrationV2] legacy experimental DSH cleanup ${result.status} (attempt=${result.attempts ?? 0}): ${result.warnings.join('; ')}`,
    );
  }
  return result;
}

export async function runPreBootLegacyOpenClawMigration(options: {
  userDataDir: string;
  sqlitePath: string;
}): Promise<LegacyOpenClawMigrationResult> {
  try {
    const result = await runLegacyOpenClawMigration({
      userDataDir: options.userDataDir,
      sqlitePath: options.sqlitePath,
      isPackaged: app.isPackaged,
      deferDisposableCacheCleanup: true,
    });
    console.log(`[MigrationV2] startup check completed: status=${result.status}`);
    if (result.error) {
      console.error('[MigrationV2] Migration failed', { rolledBack: result.rolledBack }, result.error);
    }
    return result;
  } catch (error) {
    console.error('[MigrationV2] unexpected startup migration error:', error);
    return {
      status: MigrationV2Status.Failed,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function mapDshHostStatusToEngineStatus(hostStatus: DshHostStatus): DshCompatEngineStatus {
  const version = hostStatus.runtimeVersion ?? '';
  const recovery = hostStatus.profileRecovery ? { profileRecovery: hostStatus.profileRecovery } : {};
  switch (hostStatus.phase) {
    case DshHostPhase.Ready:
      return { phase: OpenClawEnginePhase.Running, version, ...recovery,
        ...(hostStatus.channelsUnavailable ? { channelsUnavailable: true } : {}) };
    case DshHostPhase.Starting:
    case DshHostPhase.Restarting:
      return {
        phase: OpenClawEnginePhase.Starting,
        version,
        message: 'Starting DeepSeek Harness runtime...',
      };
    case DshHostPhase.Failed:
      return {
        phase: OpenClawEnginePhase.Error,
        version,
        ...recovery,
        ...(hostStatus.startupErrorCode ? { errorCode: hostStatus.startupErrorCode } : {}),
        message: hostStatus.lastError ?? 'DeepSeek Harness host failed to start',
      };
    case DshHostPhase.Stopped:
    default:
      return {
        phase: OpenClawEnginePhase.Ready,
        version,
      };
  }
}

function createSqliteKvStoragePort(db: Database.Database): {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
} {
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER)');
  return {
    get(key: string): string | null {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as
        | { value?: string }
        | undefined;
      return typeof row?.value === 'string' ? row.value : null;
    },
    set(key: string, value: string): void {
      db.prepare('INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run(
        key,
        value,
        Date.now(),
      );
    },
    delete(key: string): void {
      db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    },
  };
}

function createSafeStorageCipher(): {
  encrypt(plain: string): string;
  decrypt(encoded: string): string;
} {
  return {
    encrypt(plain: string): string {
      try {
        if (safeStorage.isEncryptionAvailable()) {
          return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
        }
      } catch {
        // Fall through to base64 when OS keyring is unavailable.
      }
      return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
    },
    decrypt(encoded: string): string {
      if (encoded.startsWith('safe:')) {
        return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64'));
      }
      return decodePlainOrBase64McpOAuthToken(encoded);
    },
  };
}

function resolveBundledNpmBinDir(): string | undefined {
  const candidate = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
    : path.join(app.getAppPath(), 'node_modules', 'npm', 'bin');
  return fs.existsSync(candidate) ? candidate : undefined;
}

const DSH_CACHED_SHELL_PATH_KV_KEY = 'dsh_cached_shell_path_v1';
const LEGACY_SESSIONS_BACKFILL_KV_KEY = 'engine.migration.v2.legacySessionsBackfillV1';
const DSH_CLEAN_SHUTDOWN_MARKER_FILENAME = 'clean-shutdown.json';
const FIRST_LAUNCH_SHELL_PATH_TIMEOUT_MS = 1_500;

function resolveDshChildEnvAdditions(
  executablePath: string,
): DshChildEnvAdditions {
  const npmBinDir = resolveBundledNpmBinDir();
  const nodeShimDir = ensureElectronNodeShim(executablePath, npmBinDir);
  const prependPathDirs: string[] = [];
  const appendPathDirs: string[] = [];
  const extraEnv: Record<string, string | undefined> = {};

  if (process.platform !== 'win32' && app.isPackaged) {
    // Never run `execSync(shell -lc ...)` on the Electron main thread during boot;
    // use the KV-seeded / async-resolved shell PATH with safe POSIX fallbacks.
    const shellPath = getCachedUserShellPath();
    if (shellPath) {
      appendPathDirs.push(...shellPath.split(path.delimiter).filter(Boolean));
    } else {
      appendPathDirs.push(...getFallbackCommonShellPaths());
    }
  }

  try {
    const pyEnv: Record<string, string | undefined> = { PATH: '' };
    appendPythonRuntimeToEnv(pyEnv);
    const pyPathDirs = (pyEnv.PATH || '').split(path.delimiter).filter(Boolean);
    if (pyPathDirs.length > 0) {
      // On Windows, keep bundled Python ahead of Microsoft Store WindowsApps stubs.
      prependPathDirs.push(...pyPathDirs);
    }
    for (const [key, value] of Object.entries(pyEnv)) {
      if (key.toLowerCase() === 'path' || value === undefined) continue;
      extraEnv[key] = value;
    }
  } catch (error) {
    console.warn('[DshBootstrap] Failed to resolve bundled Python runtime env:', error);
  }

  const darklineSearchDirs = [
    process.resourcesPath ? path.join(process.resourcesPath, 'darkline') : '',
    path.join(app.getAppPath(), 'vendor', 'darkline', 'current'),
  ].filter(Boolean);
  if (darklineSearchDirs.length > 0) {
    extraEnv[DSH_PDF_DARKLINE_SEARCH_DIRS_ENV] = darklineSearchDirs.join(path.delimiter);
  }

  return {
    nodeShimDir,
    npmBinDir,
    prependPathDirs,
    appendPathDirs,
    extraEnv,
  };
}

function createProxyAwareOAuthFetcher(): McpOAuthFetch {
  return (url, init) => {
    if (session?.defaultSession && typeof session.defaultSession.fetch === 'function') {
      return session.defaultSession.fetch(url, init);
    }
    return fetch(url, init);
  };
}

function resolveDshNodeToolchain(electronPath: string): DshNodeToolchain {
  const npmBinDir = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
    : path.join(app.getAppPath(), 'node_modules', 'npm', 'bin');
  const hasNpm = fs.existsSync(npmBinDir);
  let nodeShimDir: string | null = null;
  try {
    nodeShimDir = ensureElectronNodeShim(electronPath, hasNpm ? npmBinDir : undefined);
  } catch (error) {
    console.warn('[DshBootstrap] Failed to prepare Electron Node shims for DSH pnpm:', error);
  }
  const gitBinDir = resolveDshBundledGitBinDir(
    app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
    process.platform,
    fs.existsSync,
    path.join,
  );
  return {
    electronPath,
    nodeShimDir,
    npmBinDir: hasNpm ? npmBinDir : null,
    gitBinDir,
  };
}

export class DshBootstrap {
  readonly runtimeDir: string;
  readonly hostBundleDir: string;
  readonly channelsBundleDir: string | null;
  readonly executablePath: string;
  readonly nodeToolchain: DshNodeToolchain;
  readonly workspacesDir: string;

  readonly memoryService: LobsterMemoryService;
  readonly mcpOAuthManager: McpOAuthManager;
  readonly hostManager: DshHostManager;
  readonly channelsBridge: DshChannelsBridge;
  readonly runtimeAdapter: DshRuntimeAdapter;
  readonly localDshBindingStore: LocalDshSessionBindingStore;
  readonly externalSessionSync: DshExternalSessionSync | null;
  readonly subagentSessions: DshSubagentSessions;
  readonly delegatedMemoryRecorder: DshDelegatedMemoryRecorder;
  readonly delegatedRunPromoter: DshDelegatedRunPromoter;
  readonly sideChatStore: CoworkSideChatStore;
  readonly sideChatManager: DshSideChatManager;
  readonly scheduler: LobsterScheduler;

  private readonly options: DshBootstrapOptions;
  private readonly kvStorage: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    delete(key: string): void;
  };
  private defaultPermissionPreset: DshPermissionPreset;
  private readonly bridgeWiring: {
    syncDynamicHostTools: () => Promise<Record<string, unknown>>;
    dispose: () => void;
  };
  readonly workbench: DshWorkbench;
  // Never replace a detached or embedded plugin window when previewing the shell.
  readonly previewWorkbench: DshWorkbench;
  readonly nativePresentation?: CuaPresentation;
  private catalogClient?: DshWorkbench;
  private catalogTimeout?: ReturnType<typeof setTimeout>;
  private catalogSettleTimeout?: ReturnType<typeof setTimeout>;
  readonly sessionExtensionRegistry: SessionExtensionRegistry;
  private lastImInstances: DshChannelInstanceConfig[] | null = null;
  private startPromise: Promise<DshCompatEngineStatus> | null = null;
  private started = false;
  private startingInProgress = false;
  private initialConfigSynced = false;
  private initialSyncPromise: Promise<boolean> | null = null;
  private lastInitialConfigSyncFn: DshInitialConfigSyncFn | null = null;
  private lifecycleGeneration = 0;
  private configRevision = 0;
  private startupBlockStatus: DshCompatEngineStatus | null = null;
  private mcpNamesById = new Map<string, string>();
  private lastMcpServerRecords: LobsterMcpServerRecord[] = [];
  private lastNeedsReauthMcpKey = '';
  private archivedVersionDshIdsCache: {
    mutationToken: string;
    ids: Set<string>;
  } | null = null;
  private readonly mcpOAuthRefreshScheduler: McpOAuthRefreshScheduler;
  private retentionStartupTimer: ReturnType<typeof setTimeout> | null = null;
  private retentionIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private readonly cleanShutdownMarkerPath: string;
  private readonly hostPidFilePath: string;
  private initialShellPathProbe: Promise<string | null> | null = null;

  constructor(options: DshBootstrapOptions) {
    this.options = options;
    const bundled = options.runtimePaths ?? resolveBundledDshPaths({
      isPackaged: app.isPackaged,
      appRootDir: app.getAppPath(),
      resourcesDir: process.resourcesPath,
    });
    const trial = officialCuaEnabled(app.isPackaged, app.getAppPath())
      ? prepareCuaExperiment(app.getAppPath(), bundled.hostBundleDir) : undefined;
    const castDisabled = process.env.LOBSTERAI_DSH_CAST === '0';
    const presentation = trial?.native && !castDisabled ? new CuaPresentation(
      trial.native, sharedTexture, () => app.getGPUFeatureStatus().gpu_compositing?.startsWith('enabled') === true,
      undefined, process.platform === 'win32' ? probeWindowsAdapter : undefined,
    ) : undefined;
    const editorLinks = new WorkbenchEditorLinks(options.db, safeStorage);
    this.workbench = new DshWorkbench(
      options.ecosystemWindowTitle ?? 'DeepSeek Harness',
      (payload) => {
        this.sessionExtensionRegistry.updateRuntimeCatalog(payload);
      },
      undefined,
      editorLinks,
    );
    this.nativePresentation = isWebuiChatEnabled() ? undefined : presentation;
    this.previewWorkbench = new DshWorkbench('LobsterAI',
      payload => this.sessionExtensionRegistry.updateRuntimeCatalog(payload),
      this.nativePresentation ? undefined : presentation, editorLinks, bundled.runtimeDir);
    this.runtimeDir = bundled.runtimeDir;
    this.hostBundleDir = bundled.hostBundleDir;
    this.channelsBundleDir = bundled.channelsBundleDir;
    this.executablePath = options.executablePath ?? getElectronNodeRuntimePath();
    this.nodeToolchain = resolveDshNodeToolchain(this.executablePath);
    this.workspacesDir = path.join(options.userDataDir, WORKSPACES_DIR_NAME);

    fs.mkdirSync(this.workspacesDir, { recursive: true });

    this.kvStorage = createSqliteKvStoragePort(options.db);
    this.sessionExtensionRegistry = new SessionExtensionRegistry({
      sidebarScope: () => ({ account: options.cuaAccount?.() ?? '', locale: getLanguage() }),
      onSlotsChanged: () => this.broadcastScheduledTaskEvent(DshHostIpc.PluginsChanged, {}),
      kvStorage: this.kvStorage,
      onChanged: (snapshot) => {
        this.broadcastSessionExtensionsChanged(snapshot);
      },
    });
    this.defaultPermissionPreset = resolveInitialDshPermissionPreset(options.db, this.kvStorage);
    options.coworkStore.remote?.setPermissionDefault?.(this.defaultPermissionPreset);
    this.cleanShutdownMarkerPath = path.join(
      options.userDataDir,
      DSH_PROFILE_DIR_NAME,
      DSH_CLEAN_SHUTDOWN_MARKER_FILENAME,
    );
    this.hostPidFilePath = path.join(
      options.userDataDir,
      DSH_PROFILE_DIR_NAME,
      DSH_HOST_PID_FILENAME,
    );

    if (process.platform !== 'win32' && app.isPackaged) {
      const persistedShellPath = this.kvStorage.get(DSH_CACHED_SHELL_PATH_KV_KEY);
      if (persistedShellPath) {
        seedUserShellPathCache(persistedShellPath);
        // Refresh silently in background so next launch picks up any PATH updates.
        void resolveUserShellPathAsync({ forceRefresh: true }).then((fresh) => {
          if (fresh && fresh !== persistedShellPath) {
            try {
              this.kvStorage.set(DSH_CACHED_SHELL_PATH_KV_KEY, fresh);
            } catch {
              // DB may already be closed during rapid quit.
            }
          }
        }).catch((): void => undefined);
      } else {
        this.initialShellPathProbe = resolveUserShellPathAsync({
          timeoutMs: FIRST_LAUNCH_SHELL_PATH_TIMEOUT_MS,
        }).then((resolved) => {
          if (resolved) {
            try {
              this.kvStorage.set(DSH_CACHED_SHELL_PATH_KV_KEY, resolved);
            } catch {
              // DB may already be closed during rapid quit.
            }
          }
          return resolved;
        }).catch((): string | null => null);
      }
    }

    this.memoryService = new LobsterMemoryService(this.workspacesDir);
    this.mcpOAuthManager = new McpOAuthManager({
      storage: this.kvStorage,
      cipher: createSafeStorageCipher(),
      fetcher: options.mcpOAuthFetcher ?? createProxyAwareOAuthFetcher(),
    });
    this.mcpOAuthRefreshScheduler = new McpOAuthRefreshScheduler({
      oauthManager: this.mcpOAuthManager,
      onRefreshDue: async (dueServerIds) => {
        console.log(
          `[DshBootstrap] Proactive MCP OAuth refresh triggered for ${dueServerIds.length} server(s): ${dueServerIds.join(', ')}`,
        );
        const result = await this.syncMcpServersOnly('mcp-oauth-proactive-refresh');
        return { needsReauthIds: result.needsReauthIds };
      },
    });

    this.hostManager = new DshHostManager({
      cuaSettings: trial ? new CuaSettings(this.kvStorage, options.cuaAccount, trial, castDisabled) : undefined,
      presentation,
      userDataDir: options.userDataDir,
      runtimeDir: this.runtimeDir,
      hostBundleDir: this.hostBundleDir,
      channelsBundleDir: this.channelsBundleDir,
      skillsDir: options.skillsDir,
      emailConfigDir: options.emailConfigDir,
      executablePath: this.executablePath,
      resolveChildEnvAdditions: () => resolveDshChildEnvAdditions(this.executablePath),
      nodeToolchain: this.nodeToolchain,
      instanceId: options.instanceId,
      skipElectronRunAsNode: options.skipElectronRunAsNode,
      bootTimeoutMs: options.bootTimeoutMs,
      nodeToolchainSource: () => this.resolveNodeToolchain(),
      hostIpcServer: options.hostIpcServer,
    });
    if (options.webSearchHandler) {
      this.hostManager.setWebSearchHandler(options.webSearchHandler);
    }
    if (options.deliveryWitnessHandler) {
      this.hostManager.setDeliveryWitnessHandler(options.deliveryWitnessHandler);
    }

    this.channelsBridge = new DshChannelsBridge({
      hostManager: this.hostManager,
    });

    this.subagentSessions = new DshSubagentSessions(
      options.db,
      this.hostManager,
      id => options.coworkStore.getSession(id, Number.MAX_SAFE_INTEGER)?.messages ?? [],
      {
        onSubagentsChanged: (payload) => {
          this.broadcastSubagentsChanged(payload);
        },
        onDelegatedRunCompleted: ({ parentSessionId, runId }) => {
          void this.delegatedMemoryRecorder.recordIfEligible(parentSessionId, runId);
        },
      },
    );
    this.delegatedMemoryRecorder = new DshDelegatedMemoryRecorder({
      memoryService: this.memoryService,
      isMemoryEnabled: () => options.getMemoryEnabled?.() ?? true,
      getAgentName: (agentId) => (
        options.coworkStore.getAgent?.(agentId)?.name
        ?? options.coworkStore.listAgents?.().find(agent => agent.id === agentId)?.name
        ?? agentId
      ),
      getRunWithParent: (runId) => this.subagentSessions.getSubagentRunWithParent(runId),
      getSubTaskHistory: (parentSessionId, runId) => this.subagentSessions.getSubTaskHistory(parentSessionId, runId),
      markDailyMemoryRecorded: (runId) => this.subagentSessions.markDailyMemoryRecorded(runId),
    });
    this.delegatedRunPromoter = new DshDelegatedRunPromoter({
      coworkStore: {
        getSession: (id, limit) => options.coworkStore.getSession(id, limit) as CoworkSession | null | undefined,
        getAgent: (agentId) => (
          options.coworkStore.getAgent?.(agentId)
          ?? options.coworkStore.listAgents?.().find(agent => agent.id === agentId)
          ?? null
        ),
        createSession: (...args) => {
          if (!options.coworkStore.createSession) {
            throw new Error('Session creation is not supported by the current store');
          }
          return options.coworkStore.createSession(...args);
        },
        addMessage: (sessionId, message, timestamp) => options.coworkStore.addMessage(sessionId, message, timestamp),
        updateSession: (sessionId, updates) => options.coworkStore.updateSession(sessionId, updates),
      },
      subagentSessions: this.subagentSessions,
      hostManager: this.hostManager,
      beginPendingDshBinding: (sourceDshSessionId) => (
        this.externalSessionSync?.beginPendingBinding(sourceDshSessionId) ?? (() => undefined)
      ),
      recordLocalBinding: (coworkSessionId, dshSessionId) => {
        this.externalSessionSync?.recordLocalBinding(coworkSessionId, dshSessionId);
      },
      syncSessionTitleToDsh: (coworkSessionId, title) => {
        this.syncSessionTitleToDsh(coworkSessionId, title);
      },
      onSessionsChanged: (sessionIds) => {
        this.broadcastSessionsChanged(sessionIds);
      },
    });
    this.hostManager.setRemoteToolGuard((sessionId, requestId, agentId, nativeId) => {
      const child = nativeId ? this.subagentSessions.getRemoteBinding(nativeId) : undefined;
      if (child && (child.targetAgentId !== agentId || child.remoteRequestId !== requestId || child.rootCoworkSessionId !== sessionId)) {
        throw new Error('Delegated tool binding changed');
      }
      this.runtimeAdapter.assertRemoteDelegation(sessionId, requestId, agentId, child?.parentDshSessionId ?? nativeId);
    });
    this.sideChatStore = new CoworkSideChatStore(options.db);
    this.sideChatStore.resetRunningStatusesOnStartup();
    this.sideChatManager = new DshSideChatManager({
      sideChatStore: this.sideChatStore,
      coworkStore: options.coworkStore,
      hostManager: this.hostManager,
      resolveModelSelection: options.resolveModelSelection,
      resolveAllowedSkillIds: options.resolveAllowedSkillIds
        ? (sessionId, agentId) => options.resolveAllowedSkillIds!(sessionId, agentId)
        : undefined,
      resolveDefaultPermissionPreset: () => this.defaultPermissionPreset,
      resolveParentDshSessionId: (parentSessionId) => this.runtimeAdapter.resolveExistingDshSessionId(parentSessionId),
      ensureHostReadyClient: () => this.runtimeAdapter.ensureReadyClientForSideChat(),
      attachmentStageService: options.attachmentStageService,
      onTurnFinished: options.onSideChatTurnFinished,
      beginPendingDshBinding: (sourceDshSessionId) => (
        this.externalSessionSync?.beginPendingBinding(sourceDshSessionId) ?? (() => undefined)
      ),
      recordLocalBinding: (coworkSessionId, dshSessionId) => {
        this.externalSessionSync?.recordLocalBinding(coworkSessionId, dshSessionId);
      },
      syncSessionTitleToDsh: (coworkSessionId, title) => {
        this.syncSessionTitleToDsh(coworkSessionId, title);
      },
      excludeDshSession: (dshSessionId, reason) => {
        if (this.externalSessionSync) {
          this.externalSessionSync.excludeDshSession(dshSessionId, reason);
        } else {
          this.localDshBindingStore?.recordExcludedSession(dshSessionId, reason);
        }
      },
      markExcludedFileCleanupCompleted: (dshSessionId) => {
        this.localDshBindingStore?.markFileCleanupCompleted(dshSessionId);
      },
    });
    this.hostManager.setSubagentBindingHandler((request) => {
      if (request.action === 'delete') {
        this.subagentSessions.deleteAgentBinding(request.childSessionId);
        return;
      }
      assertAgentSettingsLocalWriteAllowed(request.targetAgentId);
      if (request.remoteRequestId) this.runtimeAdapter.assertRemoteDelegation(
        request.rootCoworkSessionId, request.remoteRequestId, request.targetAgentId, request.parentDshSessionId,
      );
      this.subagentSessions.recordAgentBinding({
        remoteRequestId: request.remoteRequestId,
        childSessionId: request.childSessionId,
        parentDshSessionId: request.parentDshSessionId,
        rootCoworkSessionId: request.rootCoworkSessionId,
        targetAgentId: request.targetAgentId,
      });
    });
    const persistedBindings = this.subagentSessions.listAgentBindings();
    if (persistedBindings.length > 0) {
      void this.hostManager.syncSubagentBindings(persistedBindings, { replace: true }).catch((): void => undefined);
    }
    const browserAnnotationAssetStore = new BrowserAnnotationAssetStore(
      path.join(options.userDataDir, 'browser-annotation-assets'),
    );
    this.runtimeAdapter = new DshRuntimeAdapter({
      subagentSessions: this.subagentSessions,
      sideChatManager: this.sideChatManager,
      hostManager: this.hostManager,
      store: options.coworkStore,
      resolveModelSelection: options.resolveModelSelection,
      resolveAllowedSkillIds: options.resolveAllowedSkillIds,
      resolveAgentHostCapabilities: options.resolveAgentHostCapabilities,
      onCapabilityUsed: options.onCapabilityUsed,
      waitForMcpConnections: options.waitForMcpConnections,
      resolveDefaultPermissionPreset: () => this.defaultPermissionPreset,
      onPermissionPresetChanged: async (preset, coworkSessionId) => {
        if (!coworkSessionId) {
          this.defaultPermissionPreset = preset;
          options.coworkStore.remote?.setPermissionDefault?.(preset);
          this.kvStorage.set(DSH_PERMISSION_PRESET_KV_KEY, preset);
        }
      },
      readBrowserAnnotationAsset: (identity) => {
        try {
          return browserAnnotationAssetStore.read(identity);
        } catch {
          return null;
        }
      },
      attachmentStageService: options.attachmentStageService,
      hasScheduledTask: (taskId, coworkSessionId) => {
        try {
          return this.scheduler.withSessionAccess(coworkSessionId, () => Boolean(this.scheduler.getTask(taskId)));
        } catch {
          return false;
        }
      },
    });
    if (options.attachmentStageService) {
      const stageService = options.attachmentStageService;
      this.hostManager.on('status', (hostStatus) => {
        if (hostStatus.phase !== DshHostPhase.Ready) {
          stageService.invalidateReceipts();
        }
      });
    }

    this.localDshBindingStore = new LocalDshSessionBindingStore(options.db);
    try {
      const backfilled = this.localDshBindingStore.backfillFromCoworkSessions();
      if (backfilled > 0) {
        console.log(`[DshBootstrap] Backfilled ${backfilled} local DSH session binding(s)`);
      }
    } catch (error) {
      console.warn('[DshBootstrap] Failed to backfill local DSH session bindings:', error);
    }

    if (typeof options.coworkStore.createSession === 'function') {
      const createSessionFn = options.coworkStore.createSession;
      const externalStorePort: DshExternalSyncCoworkStorePort = {
        assertSessionAccess: id => options.coworkStore.remote?.assertActor(id, options.coworkStore.remoteCreationOwner?.() ?? null),
        ...(options.coworkStore.sessionExists
          ? { sessionExists: (sessionId: string) => options.coworkStore.sessionExists!(sessionId) }
          : {}),
        getSession: (sessionId, messageLimit) => {
          const s = options.coworkStore.getSession(sessionId, messageLimit);
          if (!s) return null;
          return {
            id: s.id,
            title: s.title ?? '',
            claudeSessionId: s.claudeSessionId ?? null,
            status: s.status ?? CoworkSessionStatusValue.Idle,
            cwd: s.cwd,
            agentId: s.agentId ?? 'main',
            source: s.source ?? null,
          };
        },
        getSessionIdByClaudeSessionId: options.coworkStore.getSessionIdByClaudeSessionId,
        createSession: (
          title,
          cwd,
          systemPrompt,
          executionMode,
          activeSkillIds,
          agentId,
          modelOverride,
          createOptions,
        ) => createSessionFn(
          title,
          cwd,
          systemPrompt,
          executionMode,
          activeSkillIds,
          agentId,
          modelOverride,
          createOptions,
        ),
        addMessage: (sessionId, message, timestamp, addOptions) => (
          options.coworkStore.addExternalMessage
            ? options.coworkStore.addExternalMessage(sessionId, message, timestamp, addOptions)
            : options.coworkStore.addMessage(sessionId, message)
        ),
        updateMessageContent: (sessionId, messageId, content, metadata) => {
          options.coworkStore.updateMessageContent(sessionId, messageId, content, metadata);
        },
        updateSession: (sessionId, updates, updateOptions) => {
          if (options.coworkStore.updateExternalSession) {
            options.coworkStore.updateExternalSession(sessionId, updates, updateOptions);
          } else {
            options.coworkStore.updateSession(sessionId, updates);
          }
        },
        hasStoredMessage: options.coworkStore.hasStoredMessage,
        findExternalAssistant: (...args) => findExternalAssistant(options.db, ...args),
        readExternalStreamRows: (...args) => readExternalStreamRows(options.db, ...args),
        deleteMessage: (sessionId, messageId) => options.coworkStore.deleteMessage?.(sessionId, messageId) ?? false,
        pendingExternalUsage: () => pendingExternalUsage(options.db),
        getUserBefore: (sessionId, dshSessionId, beforeSeq) => {
          const id = externalUserBefore(options.db, sessionId, dshSessionId, beforeSeq);
          return id ? options.coworkStore.getMessage?.(sessionId, id) ?? null : null;
        },
        runSessionTransaction: operation => options.coworkStore.runSessionTransaction(operation),
        getLatestUserMessage: options.coworkStore.getLatestUserMessage,
        suppressLegacyDshReimport: options.coworkStore.suppressLegacyDshReimport,
        getMaxMessageTimestamp: options.coworkStore.getMaxMessageTimestamp,
        listAgents: options.coworkStore.listAgents,
      };
      const deletions = new LocalDshSessionDeletions(options.db);
      this.externalSessionSync = new DshExternalSessionSync({
        cleanDeletedSessionFiles: () => deletions.cleanFiles(id => this.hostManager.deleteSessionFiles(id)),
        coworkStore: externalStorePort,
        bindingStore: this.localDshBindingStore,
        runtimeBridge: {
          isLocallyActiveTurn: (coworkSessionId) => this.runtimeAdapter.isLocallyActiveTurn(coworkSessionId),
          isInternalDshSession: (dshSessionId) => (
            this.runtimeAdapter.isInternalDshSession(dshSessionId)
            || deletions.has(dshSessionId)
            || this.isArchivedMessageVersionDshSession(dshSessionId)
            || isPendingMessageEditDshSession(this.options.db, dshSessionId)
          ),
          registerDshSessionMapping: (dshSessionId, coworkSessionId) => {
            this.runtimeAdapter.registerDshSessionMapping(dshSessionId, coworkSessionId);
          },
          emitMessage: (sessionId, message) => {
            this.runtimeAdapter.emit('message', sessionId, message);
          },
          emitMessageUpdate: (sessionId, messageId, content, metadata) => {
            this.runtimeAdapter.emit('messageUpdate', sessionId, messageId, content, metadata);
          },
          emitSessionStatus: (sessionId, status) => {
            this.runtimeAdapter.emit('sessionStatus', sessionId, status);
          },
          emitComplete: (sessionId, claudeSessionId) => {
            this.runtimeAdapter.emit('complete', sessionId, claudeSessionId, { externalUsage: true });
          },
          emitError: (sessionId, error) => {
            this.runtimeAdapter.emit('error', sessionId, error, { externalUsage: true });
          },
          emitExternalRunTerminated: (sessionId, status) => {
            this.runtimeAdapter.emit('runTermination', sessionId, '', status);
          },
          notifySessionsChanged: (sessionIds) => {
            this.broadcastSessionsChanged(sessionIds);
          },
          registerExternalTurnUsageContext: (params) => {
            options.onRegisterExternalTurnUsage?.(params);
          },
          settleExternalTurnUsage: (_sessionId, ticket) => options.onSettleExternalTurnUsage?.(ticket),
          deleteSessionFiles: (dshSessionId) => this.hostManager.deleteSessionFiles(dshSessionId),
        },
        getDefaultCwd: options.getDefaultCwd,
        getDefaultTitle: () => t('dshExternalSessionDefaultTitle'),
      });
      this.runtimeAdapter.setExternalSessionSync(this.externalSessionSync);
    } else {
      this.externalSessionSync = null;
    }

    const combinedAllowRules: ApprovalAllowRulePort = {
      isToolAllowedAlways: (params) => (
        this.runtimeAdapter.isToolAllowedInSession(params)
        || Boolean(options.allowRules?.isToolAllowedAlways(params))
      ),
    };

    this.scheduler = new LobsterScheduler({
      db: options.db,
      ownership: options.coworkStore,
      executor: (task, signal, runId) => this.executeScheduledTask(task, signal, runId),
    });

    this.scheduler.on('statusUpdate', (event: ScheduledTaskStatusEvent) => {
      this.broadcastScheduledTaskEvent(ScheduledTaskIpc.StatusUpdate, event);
    });
    this.scheduler.on('runUpdate', (event: ScheduledTaskRunEvent) => {
      this.broadcastScheduledTaskEvent(ScheduledTaskIpc.RunUpdate, event);
    });
    this.scheduler.on('refresh', () => {
      this.broadcastScheduledTaskEvent(ScheduledTaskIpc.Refresh);
    });

    this.bridgeWiring = wireDshHostBridge({
      hostManager: this.hostManager,
      memoryService: this.memoryService,
      isMemoryEnabled: options.getMemoryEnabled,
      scheduler: this.scheduler,
      resolveSessionScheduleId: id => options.coworkStore.getSession(id, 0)?.scheduledTaskId,
      onScheduleMutated: () => {
        this.broadcastScheduledTaskEvent(ScheduledTaskIpc.Refresh);
      },
      resolvePopoScheduleGroup: options.resolvePopoScheduleGroup,
      resolveActiveImScheduleDelivery: options.resolveActiveImScheduleDelivery,
      allowRules: combinedAllowRules,
      toolProviders: options.toolProviders,
    });

    // Seed initial persisted permission preset & memory policy into DshHostManager so they replay on boot.
    void this.hostManager.setPermissionPreset(this.defaultPermissionPreset).catch((): void => undefined);
    if (options.getMemoryEnabled) {
      void this.hostManager
        .syncMemoryPolicy({ enabled: options.getMemoryEnabled() !== false })
        .catch((): void => undefined);
    }

    this.hostManager.on('phaseChange', (_phase, hostStatus: DshHostStatus) => {
      if (hostStatus.phase !== DshHostPhase.Ready) {
        this.workbench.dispose();
        this.previewWorkbench.dispose();
        this.closeCatalogClient();
        this.sessionExtensionRegistry.resetPluginSlots();
        if (this.hostManager.isBaseProfile?.()) {
          this.sessionExtensionRegistry.syncPlugins({
            runtimeVersion: hostStatus.runtimeVersion,
            plugins: [],
            safeMode: true,
          });
        }
      }
      options.onStatusChange?.(this.mapEffectiveEngineStatus(hostStatus), hostStatus);
      if (hostStatus.phase === DshHostPhase.Ready) {
        this.runtimeAdapter.syncHostConnection();
        void this.refreshSessionExtensions();
      }
      if (hostStatus.phase === DshHostPhase.Ready && !hostStatus.channelsUnavailable && this.lastImInstances) {
        void this.channelsBridge.syncInstances(this.lastImInstances).catch((error) => {
          console.warn('[DshBootstrap] Failed to replay IM channels after host ready:', error);
        });
      }
    });

    this.hostManager.on('pluginsChanged', () => {
      if (!this.previewWorkbench.hasLiveClient && !this.workbench.hasLiveClient) {
        this.closeCatalogClient();
        this.sessionExtensionRegistry.resetPluginSlots();
      }
      void this.refreshSessionExtensions();
    });

    this.hostManager.on('log', (entry: { stream: string; text: string }) => {
      const trimmed = entry.text.trim();
      if (!trimmed) return;
      if (entry.stream === 'stderr') {
        if (isSocketBufferError(trimmed)) void logSocketPressure(this.hostManager.getStatus().pid);
        const level = /^\[dsh-logger\]\[(info|warn|error)\]\[/.exec(trimmed)?.[1] as 'info' | 'warn' | 'error' | undefined;
        if (level) console[level](trimmed);
        else console.warn(`[DSH:stderr] ${trimmed}`);
      } else {
        console.debug(`[DSH:stdout] ${trimmed}`);
      }
    });
  }

  private mapEffectiveEngineStatus(hostStatus: DshHostStatus): DshCompatEngineStatus {
    if (this.startupBlockStatus) {
      return this.startupBlockStatus;
    }
    const mapped = mapDshHostStatusToEngineStatus(hostStatus);
    if (this.startingInProgress && mapped.phase === OpenClawEnginePhase.Running) {
      return {
        phase: OpenClawEnginePhase.Starting,
        version: mapped.version,
        message: 'Synchronizing DeepSeek Harness configuration...',
      };
    }
    // A healthy host can still have no providers. Callers joining a bootstrap
    // use the returned phase to decide whether they may dispatch a turn.
    if (mapped.phase === OpenClawEnginePhase.Running && this.lastInitialConfigSyncFn && !this.initialConfigSynced) {
      const pending = this.initialSyncPromise !== null || !this.started;
      return {
        ...mapped,
        phase: pending ? OpenClawEnginePhase.Starting : OpenClawEnginePhase.Error,
        message: t(pending ? 'coworkErrorEngineNotReady' : 'dshInitialConfigFailed'),
        canRetry: !pending,
      };
    }
    return mapped;
  }

  private async checkWindowsLoopbackBeforeStart(): Promise<DshCompatEngineStatus | null> {
    const generation = this.lifecycleGeneration;
    const platform = this.options.platform ?? process.platform;
    if (platform !== 'win32') {
      return null;
    }
    const detector = this.options.detectLoopbackBlock ?? detectLoopbackBlock;
    let loopback = await detector();
    if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
    // On a cold launch the usual orphan cleanup runs after this check, and
    // Quick Repair bypasses that startup path entirely.
    if (loopback.last.code === SOCKET_BUFFER_ERROR) {
      const { phase, pid } = this.hostManager.getStatus();
      if (pid === null && (phase === DshHostPhase.Stopped || phase === DshHostPhase.Failed)) {
        const reaped = await reapOrphanedDshRuntimes({
          platform, executablePath: this.executablePath, runtimeDir: this.runtimeDir,
          pidFilePath: this.hostPidFilePath,
        }).catch((): number => 0);
        if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
        loopback = await detector();
        if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
        console.warn('[DshBootstrap] Retested socket availability after cleanup', {
          reaped, outcome: loopback.last.outcome, code: loopback.last.code,
        });
      }
    }
    const exhausted = loopback.last.code === SOCKET_BUFFER_ERROR;
    if (exhausted) void logSocketPressure();
    if (!exhausted && loopback.last.outcome === LoopbackSelfTestOutcome.Inconclusive) {
      console.warn(
        `[DshBootstrap] loopback self-test inconclusive (${loopback.last.code ?? 'UNKNOWN'}) in ${loopback.last.elapsedMs}ms; continuing DSH start`,
      );
      return null;
    }
    if (!exhausted && !loopback.blocked) {
      return null;
    }
    const code = loopback.last.code ?? 'ETIMEDOUT';
    console.error(
      `[DshBootstrap] loopback self-test failed after ${loopback.attempts} attempts (${code}, ${loopback.last.elapsedMs}ms); pausing DSH start`,
    );
    const version = this.hostManager.getStatus().runtimeVersion ?? '';
    const status: DshCompatEngineStatus = {
      phase: OpenClawEnginePhase.Error,
      version,
      errorCode: exhausted ? OpenClawEngineErrorCode.NetworkResourcesUnavailable : OpenClawEngineErrorCode.LoopbackBlocked,
      message: t('openClawLoopbackBlocked', { code }),
      canRetry: true,
    };
    this.startupBlockStatus = status;
    this.startingInProgress = false;
    this.emitStatusChange();
    return status;
  }

  private emitStatusChange(): void {
    const hostStatus = this.hostManager.getStatus();
    this.options.onStatusChange?.(this.mapEffectiveEngineStatus(hostStatus), hostStatus);
  }

  getEngineStatus(): DshCompatEngineStatus {
    return this.mapEffectiveEngineStatus(this.hostManager.getStatus());
  }

  isInitialConfigSynced(): boolean {
    return this.initialConfigSynced;
  }

  isBootstrapInProgress(): boolean {
    return this.startingInProgress || this.startPromise !== null;
  }

  /**
   * True once the DSH host is healthy, bootstrap startup has completed, and the
   * initial providers/MCP/skills/agents config sync has landed in the live host.
   */
  isReadyForTurns(): boolean {
    return this.started && !this.startingInProgress && this.hostManager.isReady() && this.initialConfigSynced;
  }

  canQueueTurnDuringReconnect(): boolean {
    return this.started && !this.startingInProgress && this.initialConfigSynced
      && !this.hostManager.isReady() && this.hostManager.hasLiveHost();
  }

  resolveNodeToolchain(): DshNodeToolchain {
    const npmBinDir = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
      : path.join(app.getAppPath(), 'node_modules', 'npm', 'bin');
    const hasNpm = fs.existsSync(npmBinDir);
    let nodeShimDir: string | null = null;
    try {
      nodeShimDir = ensureElectronNodeShim(this.executablePath, hasNpm ? npmBinDir : undefined);
    } catch (error) {
      console.warn('[DshBootstrap] Could not prepare Electron node shims for bundled pnpm:', error);
    }
    const resourcesDir = app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), 'resources');
    const gitBinDir = resolveDshBundledGitBinDir(
      resourcesDir,
      process.platform,
      fs.existsSync,
      path.join,
    );
    return {
      electronPath: this.executablePath,
      nodeShimDir,
      npmBinDir: hasNpm ? npmBinDir : null,
      gitBinDir,
    };
  }

  getPermissionPreset(sessionId?: string): {
    preset: DshPermissionPreset;
    defaultPreset: DshPermissionPreset;
  } {
    return {
      preset: this.runtimeAdapter.getEffectivePermissionPreset(sessionId),
      defaultPreset: this.defaultPermissionPreset,
    };
  }

  async setPermissionPreset(
    preset: DshPermissionPreset,
    sessionId?: string,
    checkAccess?: () => void,
  ): Promise<{ preset: DshPermissionPreset; defaultPreset: DshPermissionPreset }> {
    const validated = parseDshPermissionPreset(preset);
    if (!validated) {
      throw new Error(`Unsupported DSH permission preset: "${String(preset)}"`);
    }
    const normalizedSessionId = typeof sessionId === 'string' && sessionId.trim()
      ? sessionId.trim()
      : undefined;
    // Update the persisted global default ONLY when switching without a session scope
    // (home / new-session composer). Per-session switches stay isolated to that session.
    if (!normalizedSessionId) {
      this.defaultPermissionPreset = validated;
      this.options.coworkStore.remote?.setPermissionDefault?.(validated);
      this.kvStorage.set(DSH_PERMISSION_PRESET_KV_KEY, validated);
    }
    await this.runtimeAdapter.setSessionPermissionPreset(validated, normalizedSessionId, checkAccess);
    return this.getPermissionPreset(normalizedSessionId);
  }

  // Reuse the active client. If it was released on idle or the workbench
  // isn't rolled out, let a sandboxed, unmounted client load the same modules.
  // It never receives a conversation, editor, CUA presentation or file grant.
  ensurePluginCatalog(owner: BrowserWindow, url: string, current: () => boolean): boolean {
    if (this.previewWorkbench.hasLiveClient || this.workbench.hasLiveClient || this.catalogClient?.hasLiveClient) return true;
    this.closeCatalogClient();
    const client = new DshWorkbench('LobsterAI', payload => {
      if (this.catalogClient !== client || !current()) return;
      this.sessionExtensionRegistry.updateRuntimeCatalog(payload);
      // Release the hidden discovery client shortly after slot registration settles
      // instead of holding an idle Chromium renderer for the full 20s timeout.
      if (!this.sessionExtensionRegistry.needsPluginCatalog) {
        clearTimeout(this.catalogSettleTimeout);
        this.catalogSettleTimeout = setTimeout(() => {
          if (this.catalogClient === client) this.closeCatalogClient();
        }, 800);
      }
    }, undefined, undefined, this.runtimeDir);
    this.catalogClient = client;
    // Allow asynchronous registrations, but bound lifetime even if loading fails.
    this.catalogTimeout = setTimeout(() => this.closeCatalogClient(), 20_000);
    return client.warm(owner, url, current, WebUiSource.Catalog);
  }

  private closeCatalogClient(): void {
    clearTimeout(this.catalogTimeout);
    clearTimeout(this.catalogSettleTimeout);
    this.catalogTimeout = undefined;
    this.catalogSettleTimeout = undefined;
    this.catalogClient?.dispose();
    this.catalogClient = undefined;
  }

  async refreshSessionExtensions(): Promise<SessionExtensionCatalogSnapshot> {
    try {
      const status = this.hostManager.getStatus();
      const { plugins, hmrAvailable } = await listEnrichedPlugins(this.hostManager, status.profileDir, this.runtimeDir, true);
      const safeMode = Boolean(this.hostManager.isBaseProfile?.());
      return this.sessionExtensionRegistry.syncPlugins({
        runtimeVersion: status.runtimeVersion ?? '',
        plugins,
        safeMode,
        provisional: !hmrAvailable && !safeMode,
      });
    } catch (error) {
      console.warn('[DshBootstrap] Failed to refresh session extensions:', error);
      return this.sessionExtensionRegistry.getSnapshot();
    }
  }

  private broadcastSessionExtensionsChanged(snapshot: SessionExtensionCatalogSnapshot): void {
    this.broadcastScheduledTaskEvent(SessionExtensionIpc.Changed, snapshot);
  }

  private broadcastScheduledTaskEvent(channel: string, payload?: unknown): void {
    if (typeof BrowserWindow?.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      if (payload === undefined) {
        win.webContents.send(channel);
      } else {
        win.webContents.send(channel, payload);
      }
    }
  }

  private broadcastMcpChanged(): void {
    if (typeof BrowserWindow?.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(McpIpcChannel.Changed);
      } catch {
        // ignore destroyed windows
      }
    }
  }

  private broadcastSessionsChanged(sessionIds: string[]): void {
    if (sessionIds.length === 0 || typeof BrowserWindow?.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds });
      } catch {
        // ignore destroyed windows
      }
    }
  }

  private broadcastSubagentsChanged(payload: {
    parentSessionId: string;
    agentIds: string[];
    runId?: string;
    status?: string;
  }): void {
    if (typeof BrowserWindow?.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(CoworkIpcChannel.SubagentsChanged, payload);
      } catch {
        // ignore destroyed windows
      }
    }
  }

  private isArchivedMessageVersionDshSession(dshSessionId: string): boolean {
    const trimmed = dshSessionId.trim();
    if (!trimmed) return false;
    try {
      const db = this.options.db;
      if (!hasTableCached(db, 'cowork_message_versions')) return false;
      const mutationToken = getDbMutationToken(db);
      if (this.archivedVersionDshIdsCache && this.archivedVersionDshIdsCache.mutationToken === mutationToken) {
        return this.archivedVersionDshIdsCache.ids.has(trimmed.toLowerCase());
      }
      const rows = prepareCached(
        db,
        'SELECT snapshot_json FROM cowork_message_versions WHERE active = 0',
      ).all() as Array<{ snapshot_json: string | null }>;
      const ids = new Set<string>();
      const pattern = /"dsh:([^"]+)"/gi;
      for (const row of rows) {
        if (typeof row.snapshot_json !== 'string' || !row.snapshot_json) continue;
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(row.snapshot_json)) !== null) {
          ids.add(match[1].toLowerCase());
        }
      }
      this.archivedVersionDshIdsCache = { mutationToken, ids };
      return ids.has(trimmed.toLowerCase());
    } catch {
      return false;
    }
  }

  listActiveDshSessionsForWorkspaceSync(): DshWorkspaceSessionRef[] {
    try {
      const table = this.options.db
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'cowork_sessions'")
        .get();
      if (!table) return [];
      const rows = this.options.db
        .prepare(
          `SELECT claude_session_id, cwd, updated_at
           FROM cowork_sessions
           WHERE claude_session_id LIKE ?
             AND cwd IS NOT NULL
             AND TRIM(cwd) != ''
           ORDER BY updated_at DESC`,
        )
        .all(`${DSH_SESSION_ID_PREFIX}%`) as Array<{
          claude_session_id: string;
          cwd: string;
          updated_at: number | null;
        }>;
      const refs: DshWorkspaceSessionRef[] = [];
      for (const row of rows) {
        const sid = row.claude_session_id.slice(DSH_SESSION_ID_PREFIX.length).trim();
        const cwd = row.cwd.trim();
        if (!sid || !cwd) continue;
        refs.push({
          sessionId: sid,
          cwd,
          ...(typeof row.updated_at === 'number' ? { updatedAt: row.updated_at } : {}),
        });
      }
      return refs;
    } catch {
      return [];
    }
  }

  async refreshAgentWorkspacesWithSessions(
    workspaceDirectories?: string[],
  ): Promise<Record<string, unknown>> {
    return this.hostManager.refreshAgentWorkspaces(
      workspaceDirectories,
      this.listActiveDshSessionsForWorkspaceSync(),
    );
  }

  syncSessionTitleToDsh(coworkSessionId: string, title: string): void {
    const trimmedTitle = title.trim();
    if (!coworkSessionId || !trimmedTitle || !this.hostManager.isReady()) return;
    const dshSessionId =
      this.localDshBindingStore.getByCoworkSessionId(coworkSessionId)?.dshSessionId
      ?? this.runtimeAdapter.resolveExistingDshSessionId(coworkSessionId);
    if (!dshSessionId) return;
    try {
      const client = this.hostManager.getClient();
      const rename = () => client.renameSession(dshSessionId, trimmedTitle);
      const request = this.externalSessionSync?.syncLocalTitle(coworkSessionId, dshSessionId, rename) ?? rename();
      void request.catch((): void => undefined);
    } catch {
      // Best-effort title sync when client is transitioning.
    }
  }

  private scheduleOneShotLegacySessionBackfill(startGeneration: number): void {
    if (this.kvStorage.get(LEGACY_SESSIONS_BACKFILL_KV_KEY)) return;
    const isCancelled = () => startGeneration !== this.lifecycleGeneration;
    void backfillLegacySessionsToDshAsync({
      db: this.options.db,
      userDataDir: this.options.userDataDir,
      isCancelled,
      onSessionSeeded: ({ coworkSessionId, dshSessionId, maxSeq }) => {
        try {
          this.localDshBindingStore.upsertBinding({
            coworkSessionId,
            dshSessionId,
            syncedSeq: maxSeq,
            origin: CoworkSessionSource.Desktop,
          });
        } catch {
          // Best-effort binding record; backfill remains idempotent.
        }
      },
    }).then(async (res) => {
      if (res.cancelled || isCancelled()) return;
      try {
        this.kvStorage.set(
          LEGACY_SESSIONS_BACKFILL_KV_KEY,
          JSON.stringify({
            completedAt: new Date().toISOString(),
            sessionsPreSeeded: res.sessionsPreSeeded,
            sessionsPreservedForLazyBridge: res.sessionsPreservedForLazyBridge,
          }),
        );
      } catch {
        // DB may have closed during rapid shutdown.
      }
      if (res.sessionsPreSeeded > 0) {
        console.log(
          `[MigrationV2] backfilled ${res.sessionsPreSeeded} legacy Cowork session(s) into DSH`,
        );
        if (this.hostManager.isReady()) {
          await this.refreshAgentWorkspacesWithSessions().catch((): void => undefined);
        }
      }
    }).catch((error) => {
      console.warn('[MigrationV2] background legacy session backfill failed:', error);
    });
  }

  private notifyNeedsReauthMcpIds(needsReauthIds: string[], reason: string): void {
    const nextKey = [...needsReauthIds].sort().join(',');
    if (needsReauthIds.length > 0) {
      console.warn(
        `[DshBootstrap] MCP OAuth re-authorization required (${reason}) for ${needsReauthIds.length} server(s): ${needsReauthIds.join(', ')}`,
      );
    }
    if (nextKey !== this.lastNeedsReauthMcpKey) {
      this.lastNeedsReauthMcpKey = nextKey;
      if (needsReauthIds.length > 0) {
        this.options.onMcpOAuthNeedsReauth?.(needsReauthIds);
      }
      this.broadcastMcpChanged();
    }
  }

  getMcpServerNames(): Iterable<string> {
    return this.mcpNamesById.values();
  }

  async getMcpToolStatus(serverId: string): Promise<McpToolStatus> {
    const name = this.mcpNamesById.get(serverId);
    if (!name || !this.hostManager.isReady()) return McpToolStatus.Unavailable;
    try {
      const health = await this.hostManager.getClient().callOps<{
        mcpServers: Array<{ name: string; configured: boolean; status?: DshMcpToolHealth }>;
      }>(DshOpsAction.Health, undefined, AbortSignal.timeout(3000));
      const server = health.mcpServers.find(item => item.name === name && item.configured);
      return this.mcpNamesById.get(serverId) === name ? classifyMcpTools(server?.status) : McpToolStatus.Unavailable;
    } catch {
      return McpToolStatus.Unavailable;
    }
  }

  async syncMcpServersOnly(reason: string): Promise<{
    success: boolean;
    needsReauthIds: string[];
    error?: string;
  }> {
    try {
      const { servers, needsReauthIds, namesById } = await buildDshMcpServerSpecs(
        this.lastMcpServerRecords,
        this.mcpOAuthManager,
      );
      this.mcpNamesById = namesById;
      const mcpSyncResult = await this.hostManager.syncMcpServers(servers);
      if (mcpSyncResult && typeof mcpSyncResult === 'object') {
        if (mcpSyncResult.available === false) {
          console.warn(`[DshBootstrap] syncMcpServers (${reason}) reported mcpManager unavailable`);
        }
        const mcpErrors = Array.isArray(mcpSyncResult.errors) ? mcpSyncResult.errors : [];
        if (mcpErrors.length > 0) {
          console.warn(
            `[DshBootstrap] syncMcpServers (${reason}) reported ${mcpErrors.length} error(s): ${mcpErrors.join('; ')}`,
          );
        }
      }
      this.mcpOAuthRefreshScheduler.updateTrackedServers(
        this.lastMcpServerRecords.filter((s) => s.enabled && s.oauthEnabled).map((s) => s.id),
        needsReauthIds,
      );
      this.notifyNeedsReauthMcpIds(needsReauthIds, reason);
      return { success: true, needsReauthIds };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[DshBootstrap] syncMcpServersOnly (${reason}) failed:`, message);
      return { success: false, needsReauthIds: [], error: message };
    }
  }

  /**
   * Deduplicated startup: concurrent callers share a single in-flight boot
   * promise so orphan reaping, host startup, dynamic host tool registration,
   * optional initial config sync, and scheduler activation never run twice
   * concurrently. Failed boots clear the in-flight promise so retries succeed.
   */
  async start(options?: DshBootstrapStartOptions): Promise<DshCompatEngineStatus> {
    if (this.started) {
      if (!this.hostManager.isReady()) await this.hostManager.start();
      if (options?.syncInitialConfig && !this.initialConfigSynced) {
        this.lastInitialConfigSyncFn = options.syncInitialConfig;
        if (await this.runInitialConfigSync(options.syncInitialConfig) && this.isReadyForTurns()) {
          this.scheduler.start();
        }
        this.emitStatusChange();
      }
      return this.getEngineStatus();
    }

    if (this.startPromise) {
      await this.startPromise;
      if (options?.syncInitialConfig && !this.lastInitialConfigSyncFn && !this.initialConfigSynced && this.hostManager.isReady()) {
        this.lastInitialConfigSyncFn = options.syncInitialConfig;
        await this.runInitialConfigSync(options.syncInitialConfig);
      }
      return this.getEngineStatus();
    }

    const run = this.doStart(options).finally(() => {
      if (this.startPromise === run) {
        this.startPromise = null;
      }
    });
    this.startPromise = run;
    return run;
  }

  private async doStart(options?: DshBootstrapStartOptions): Promise<DshCompatEngineStatus> {
    const startGeneration = this.lifecycleGeneration;
    const isSuperseded = (): boolean => startGeneration !== this.lifecycleGeneration;
    if (options?.syncInitialConfig) {
      this.lastInitialConfigSyncFn = options.syncInitialConfig;
    }
    this.startupBlockStatus = null;
    this.startingInProgress = true;
    try {
      const loopbackBlockedStatus = await this.checkWindowsLoopbackBeforeStart();
      if (loopbackBlockedStatus) {
        return loopbackBlockedStatus;
      }
      if (isSuperseded()) {
        return this.getEngineStatus();
      }

      // One-shot idempotent backfills for users who completed v2 migration before
      // `cron_jobs`, Tavily, or `mcp_oauth_stores` extraction landed.
      // All run concurrently with DSH boot and return instantaneously once completed.
      const cronBackfillPromise = backfillLegacyScheduledTasksFromBackup({
        userDataDir: this.options.userDataDir,
        db: this.options.db,
      }).catch((error) => {
        console.warn('[MigrationV2] scheduled task backup backfill failed:', error);
        return { status: 'failed' as const, tasksImported: 0, runsImported: 0 };
      });
      const tavilyBackfillPromise = backfillLegacyTavilyFromBackup({
        userDataDir: this.options.userDataDir,
        db: this.options.db,
      }).catch((error) => {
        console.warn('[MigrationV2] legacy Tavily MCP backfill failed:', error);
        return { status: 'failed' as const, migrated: false };
      });
      const mcpOAuthBackfillPromise = backfillLegacyMcpOAuthTokensFromBackup({
        userDataDir: this.options.userDataDir,
        db: this.options.db,
        isPackaged: app.isPackaged,
      }).catch((error) => {
        console.warn('[MigrationV2] MCP OAuth backup backfill failed:', error);
        return { status: 'failed' as const, tokensMigrated: 0, migratedServerIds: [] as string[] };
      });

      // One-shot idempotent backfill for already-migrated v2 DBs so SQLite-only
      // active `user_memories` rows are recovered into `workspaces/main/MEMORY.md`.
      try {
        const memoryBackfill = backfillLegacyUserMemories({
          userDataDir: this.options.userDataDir,
          db: this.options.db,
          memoryService: this.memoryService,
        });
        if (memoryBackfill.memoriesImported > 0) {
          console.log(
            `[MigrationV2] backfilled ${memoryBackfill.memoriesImported} legacy SQLite user_memories into MEMORY.md`,
          );
        }
      } catch (error) {
        console.warn('[MigrationV2] legacy user_memories backfill failed:', error);
      }

      // One-shot idempotent cleanup removing legacy OpenClaw Dreaming promotion
      // noise (`## Promoted From Short-Term Memory (...)` / `memory/.dreams/...`)
      // from migrated agent `MEMORY.md` files without touching user memories.
      try {
        const dreamingCleanup = cleanupLegacyDreamingPromotions({
          userDataDir: this.options.userDataDir,
          db: this.options.db,
          memoryService: this.memoryService,
        });
        if (dreamingCleanup.filesCleaned > 0) {
          console.log(
            `[MigrationV2] stripped ${dreamingCleanup.entriesRemoved} legacy dreaming promotion entry(s) across ${dreamingCleanup.filesCleaned} MEMORY.md file(s)`,
          );
        }
      } catch (error) {
        console.warn('[MigrationV2] legacy dreaming promotions cleanup failed:', error);
      }

      await Promise.all([
        prepareArchivedLegacyTranscripts(this.options.userDataDir, this.options.db).catch((error: unknown) => {
          console.warn('[MigrationV2] Could not prepare archived OpenClaw transcripts:', error);
        }),
        reapOrphanedDshRuntimes({
          executablePath: this.executablePath,
          runtimeDir: this.runtimeDir,
          cleanShutdownMarkerPath: this.cleanShutdownMarkerPath,
          pidFilePath: this.hostPidFilePath,
        }).catch((): number => 0),
        this.initialShellPathProbe?.catch((): string | null => null) ?? Promise.resolve(null),
      ]);
      this.initialShellPathProbe = null;
      if (isSuperseded()) return this.getEngineStatus();
      if (typeof clearDshCleanShutdownMarker === 'function') {
        clearDshCleanShutdownMarker(this.cleanShutdownMarkerPath);
      }
      try {
        await this.hostManager.start();
      } catch (error) {
        if (!(error instanceof DshHostBootTimeoutError) || !this.startingInProgress
          || isAutomaticBaseMode(this.hostManager.getStatus().profileRecovery)) throw error;
        // A later host-only start cannot restore initial IM configuration or
        // activate the scheduler. Keep the retry inside this bootstrap.
        console.warn('[DshBootstrap] Host launch timed out, retrying startup with the saved configuration');
        await this.hostManager.start();
      }
      if (isSuperseded()) {
        await this.shutdownChannelsGracefully();
        await this.hostManager.stop().catch((): void => undefined);
        return this.getEngineStatus();
      }
      await this.bridgeWiring.syncDynamicHostTools().catch((error) => {
        console.warn('[DshBootstrap] Failed to sync dynamic host tools:', error);
      });

      // Legacy backup backfills can extract large tar archives (multi-second I/O);
      // process their results in the background so startup and turns are never blocked.
      void Promise.all([
        cronBackfillPromise,
        tavilyBackfillPromise,
        mcpOAuthBackfillPromise,
      ]).then(async ([backfill, tavilyBackfill, oauthBackfill]) => {
        if (backfill.tasksImported > 0 || backfill.runsImported > 0) {
          console.log(
            `[MigrationV2] backfilled ${backfill.tasksImported} scheduled tasks and ${backfill.runsImported} run records from legacy backup`,
          );
          this.broadcastScheduledTaskEvent(ScheduledTaskIpc.Refresh);
        }
        if (tavilyBackfill.migrated) {
          console.log('[MigrationV2] backfilled legacy Tavily plugin config into SQLite mcp_servers');
          this.broadcastMcpChanged();
        }
        if (oauthBackfill.tokensMigrated > 0) {
          console.log(
            `[MigrationV2] backfilled ${oauthBackfill.tokensMigrated} MCP OAuth token(s) from legacy backup`,
          );
          if (this.lastMcpServerRecords.length > 0 && this.hostManager.isReady()) {
            await this.syncMcpServersOnly('mcp-oauth-legacy-backfill');
          }
          this.broadcastMcpChanged();
        }
      }).catch((error) => {
        console.warn('[MigrationV2] background backfill finalization failed:', error);
      });

      if (isSuperseded()) {
        await this.shutdownChannelsGracefully();
        await this.hostManager.stop().catch((): void => undefined);
        return this.getEngineStatus();
      }

      if (options?.syncInitialConfig) {
        await this.runInitialConfigSync(options.syncInitialConfig);
      }

      if (isSuperseded()) {
        await this.shutdownChannelsGracefully();
        await this.hostManager.stop().catch((): void => undefined);
        return this.getEngineStatus();
      }

      if (!options?.syncInitialConfig || this.initialConfigSynced) this.scheduler.start();
      this.started = true;
      this.startingInProgress = false;
      this.emitStatusChange();
      this.scheduleOneShotLegacySessionBackfill(startGeneration);
      this.startScheduledTaskRetentionSweep();
      return this.getEngineStatus();
    } catch (error) {
      this.startingInProgress = false;
      this.emitStatusChange();
      throw error;
    }
  }

  /**
   * Run (or join) the initial config sync against the live DSH host.
   * Deduplicates concurrent callers and allows retries when a previous attempt
   * failed or returned `{ success: false }`.
   */
  async runInitialConfigSync(
    syncFn: DshInitialConfigSyncFn,
    options: { force?: boolean } = {},
  ): Promise<boolean> {
    if (!options.force && this.initialConfigSynced && this.hostManager.isReady()) {
      return true;
    }
    if (!options.force && this.initialSyncPromise) {
      return this.initialSyncPromise;
    }
    if (options.force) this.initialConfigSynced = false;
    const generation = this.lifecycleGeneration;
    const run = (async (): Promise<boolean> => {
      const outcome = await syncFn();
      if (generation !== this.lifecycleGeneration) return false;
      const ok = outcome === undefined
        ? true
        : typeof outcome === 'boolean'
          ? outcome
          : typeof outcome === 'object' && outcome !== null
            ? outcome.success !== false
            : true;
      if (ok && this.hostManager.isReady()) {
        this.initialConfigSynced = true;
      }
      return ok;
    })().finally(() => {
      if (this.initialSyncPromise === run) {
        this.initialSyncPromise = null;
      }
    });
    this.initialSyncPromise = run;
    return run;
  }

  /** Quick Repair may be invoked while the user is working in base mode. */
  async repair(desktopBusy: () => boolean) {
    const manager = this.hostManager;
    const generation = this.lifecycleGeneration;
    const busy = () => ({
      success: false, errorCode: OpenClawGatewayRepairErrorCode.Busy, status: this.getEngineStatus(),
    });
    return manager.pluginRecovery.exclusive(async () => {
      const { phase, profileRecovery } = manager.getStatus();
      if (desktopBusy() || this.isBootstrapInProgress()
        || phase === DshHostPhase.Starting || phase === DshHostPhase.Restarting) return busy();
      if (phase === DshHostPhase.Ready) {
        if (!manager.isReady()) return busy();
        const client = manager.getClient();
        const check = await client.callOps<{ idle: boolean }>(
          DshOpsAction.PluginRecoveryIdle, {}, AbortSignal.timeout(3_000),
        ).catch((): null => null);
        if (check?.idle !== true || !manager.isReady() || client !== manager.getClient()) return busy();
      }
      if (desktopBusy() || generation !== this.lifecycleGeneration || this.isBootstrapInProgress() || manager.isStopping()) return busy();
      // A plain retry from a plugin failure or a busy reader must not reset
      // files that may have changed while the notice was on screen.
      const networkFailure = this.getEngineStatus().errorCode === OpenClawEngineErrorCode.NetworkResourcesUnavailable;
      const repairProfile = !networkFailure &&
        (!isAutomaticBaseMode(profileRecovery) || profileRecovery === DshProfileRecoveryState.BaseConfig);
      console.log('[DshBootstrap] Quick Repair starting', { phase, profileRecovery, repairProfile });
      const status = await this.restart({ repairProfile });
      if (generation !== this.lifecycleGeneration) return busy();
      const configFailed = manager.isReady() && Boolean(this.lastInitialConfigSyncFn) && !this.initialConfigSynced;
      if (configFailed) console.warn('[DshBootstrap] Quick Repair restarted the Host but configuration sync failed');
      return {
        success: status.phase === OpenClawEnginePhase.Running && !status.channelsUnavailable
          && !configFailed && !isAutomaticBaseMode(status.profileRecovery),
        ...(configFailed ? { failedStage: OpenClawRepairStage.Configuration } : {}),
        status,
        ...(status.profileRecovery === DshProfileRecoveryState.Restored || status.profileRecovery === DshProfileRecoveryState.Defaults
          ? { backupPath: profileRecoveryDirectory(manager.getStatus().profileDir) } : {}),
      };
    });
  }

  async restart(options?: DshBootstrapStartOptions & { repairProfile?: boolean; beforeStop?: () => Promise<() => Promise<void>> }): Promise<DshCompatEngineStatus> {
    const generation = this.lifecycleGeneration;
    if (options?.syncInitialConfig) {
      this.lastInitialConfigSyncFn = options.syncInitialConfig;
    }
    this.startupBlockStatus = null;
    this.startingInProgress = true;
    try {
      const loopbackBlockedStatus = await this.checkWindowsLoopbackBeforeStart();
      if (loopbackBlockedStatus) {
        return loopbackBlockedStatus;
      }
      // A stalled service may not answer a graceful channel RPC. Validate
      // the confirmed task set immediately before retiring this exact Host.
      if (!options?.beforeStop) await this.shutdownChannelsGracefully();
      if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
      await this.hostManager.restart({ repairProfile: options?.repairProfile, ...(options?.beforeStop ? { beforeStop: options.beforeStop } : {}) });
      if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
      await this.bridgeWiring.syncDynamicHostTools().catch((error) => {
        console.warn('[DshBootstrap] Failed to sync dynamic host tools after restart:', error);
      });
      if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
      const syncFn = options?.syncInitialConfig
        ?? (!this.initialConfigSynced ? this.lastInitialConfigSyncFn : null);
      if (syncFn) {
        await this.runInitialConfigSync(syncFn, { force: Boolean(options?.syncInitialConfig) });
      }
      if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
      if (!syncFn || this.initialConfigSynced) this.scheduler.start();
      this.started = true;
      this.startingInProgress = false;
      this.emitStatusChange();
      this.scheduleOneShotLegacySessionBackfill(generation);
      this.startScheduledTaskRetentionSweep();
      return this.getEngineStatus();
    } catch (error) {
      if (generation !== this.lifecycleGeneration) return this.getEngineStatus();
      this.startingInProgress = false;
      this.emitStatusChange();
      throw error;
    }
  }

  /**
   * Non-destructive suspension used by the forced-login gate when a new user
   * signs out or their session expires. Stops active runs, scheduler polling,
   * the DSH child process, and all DSH-hosted IM channels while keeping
   * `bridgeWiring` and `memoryService` alive so a subsequent `start()` cleanly
   * resumes after re-authentication.
   */
  private startScheduledTaskRetentionSweep(): void {
    if (this.retentionStartupTimer || this.retentionIntervalTimer) return;
    const runSweep = () => {
      if (!this.started || this.scheduler.hasRunningTasks() || this.options.db.inTransaction) return;
      const evict = this.options.coworkStore.evictLocalSessions;
      if (!evict) return;
      try {
        const result = cleanupScheduledTaskStorage(this.options.db, {
          mode: ScheduledTaskCleanupMode.Automatic,
          ownership: this.options.coworkStore,
          evictSessions: evict,
          hasRunningTasks: () => this.scheduler.hasRunningTasks(),
        });
        if (result.deletedExpiredOneShotTasks > 0 || result.prunedRuns > 0 || result.prunedNotices > 0) {
          this.broadcastScheduledTaskEvent(ScheduledTaskIpc.Refresh);
        }
      } catch (error) {
        console.warn('[DshBootstrap] Scheduled task retention sweep failed:', error);
      }
    };
    this.retentionStartupTimer = setTimeout(() => {
      this.retentionStartupTimer = null;
      runSweep();
    }, 60_000);
    this.retentionStartupTimer.unref?.();
    this.retentionIntervalTimer = setInterval(runSweep, 24 * 60 * 60 * 1000);
    this.retentionIntervalTimer.unref?.();
  }

  private stopScheduledTaskRetentionSweep(): void {
    if (this.retentionStartupTimer) {
      clearTimeout(this.retentionStartupTimer);
      this.retentionStartupTimer = null;
    }
    if (this.retentionIntervalTimer) {
      clearInterval(this.retentionIntervalTimer);
      this.retentionIntervalTimer = null;
    }
  }

  private async shutdownChannelsGracefully(): Promise<void> {
    if (!this.channelsBundleDir || !this.channelsBridge.isReady()) return;
    try {
      await this.channelsBridge.shutdown(2_000);
    } catch (error) {
      console.warn('[DshBootstrap] Graceful IM channels shutdown failed:', error);
    }
  }

  async suspend(): Promise<void> {
    this.lifecycleGeneration += 1;
    this.started = false;
    this.startingInProgress = false;
    this.startupBlockStatus = null;
    this.initialConfigSynced = false;
    this.initialSyncPromise = null;
    this.mcpOAuthRefreshScheduler.stop();
    this.stopScheduledTaskRetentionSweep();
    this.scheduler.stop();
    this.closeEcosystemWindow();
    this.externalSessionSync?.detachClient();
    this.runtimeAdapter.stopAllSessions();
    try {
      await this.runtimeAdapter.waitForPendingStops(1_500);
      await this.shutdownChannelsGracefully();
      await this.hostManager.stop();
      if (typeof writeDshCleanShutdownMarker === 'function') {
        writeDshCleanShutdownMarker(this.cleanShutdownMarkerPath, this.executablePath);
      }
    } finally {
      this.emitStatusChange();
    }
  }

  async stop(): Promise<void> {
    this.lifecycleGeneration += 1;
    this.started = false;
    this.startingInProgress = false;
    this.startupBlockStatus = null;
    this.initialConfigSynced = false;
    this.initialSyncPromise = null;
    this.mcpOAuthRefreshScheduler.stop();
    this.stopScheduledTaskRetentionSweep();
    this.scheduler.stop();
    this.closeEcosystemWindow();
    this.externalSessionSync?.dispose();
    this.runtimeAdapter.stopAllSessions();
    try {
      await this.runtimeAdapter.waitForPendingStops(1_500);
    } catch {
      // Best-effort bounded grace window before tearing down host and bridge.
    }
    await this.shutdownChannelsGracefully();
    this.bridgeWiring.dispose();
    try {
      await this.hostManager.stop();
      if (typeof writeDshCleanShutdownMarker === 'function') {
        writeDshCleanShutdownMarker(this.cleanShutdownMarkerPath, this.executablePath);
      }
    } finally {
      try {
        this.memoryService.close();
      } catch (error) {
        console.warn('[DshBootstrap] Failed to close memory service:', error);
      }
    }
  }

  async syncAllConfig(
    input: DshBootstrapSyncInput,
    options: DshBootstrapSyncOptions = {},
  ): Promise<{
    success: boolean;
    changed: boolean;
    needsReauthMcpIds: string[];
    mcpServerConnected?: boolean;
    error?: string;
  }> {
    const generation = this.lifecycleGeneration;
    const revision = ++this.configRevision;
    const reason = options.reason && /^[a-z0-9:_-]{1,80}$/i.test(options.reason) ? options.reason : 'unspecified';
    try {
      const deferExternalSync = options.deferExternalSync === true;
      const manager = this.hostManager;
      const owner = manager.isReady() ? manager.getClient() : null;
      const batch = createConfigBatch(() =>
        owner && revision === this.configRevision && generation === this.lifecycleGeneration
          && options.isCurrent?.() !== false && !manager.isStopping() && manager.isReady()
          && manager.getClient() === owner ? owner : null, reason, deferExternalSync);
      const completed = () => {
        if (batch.retries) {
          console.info(`[DshBootstrap] Configuration recovered (reason=${reason} retries=${batch.retries})`);
        }
      };
      const providersPayload = buildDshProvidersPayload({
        providers: input.providers,
        modelAuthProxyUrl: input.modelAuthProxyUrl,
        modelAuthProxySecret: input.modelAuthProxySecret,
        virtualAliases: input.virtualAliases,
      });

      this.lastMcpServerRecords = input.mcpServers;

      batch.add(() => manager.syncProviders(providersPayload));
      batch.add(() => manager.syncSkillsPolicy(input.skillsPolicy));
      const { memoryEnabled, webAccessPolicy, agents } = input;
      if (typeof memoryEnabled === 'boolean') {
        batch.add(() => manager.syncMemoryPolicy({ enabled: memoryEnabled }));
      }
      if (webAccessPolicy) {
        batch.add(() => manager.syncWebAccessPolicy(webAccessPolicy));
      }
      if (!options.skipHostToolsSync) {
        batch.add(() => this.bridgeWiring.syncDynamicHostTools());
      }
      if (agents) {
        const workspaceDirectories = [...new Set(agents.map(
          agent => agent.workingDirectory || this.options.getDefaultCwd(agent.id),
        ))];
        const knownSessions = deferExternalSync
          ? undefined
          : this.listActiveDshSessionsForWorkspaceSync();
        const roster = agents.map(agent => agent.id === AgentId.Main && !agent.workingDirectory?.trim()
          ? { ...agent, workingDirectory: this.options.getDefaultCwd(agent.id) }
          : agent);
        batch.add(() => manager.syncAgents(
          roster,
          workspaceDirectories,
          knownSessions,
          deferExternalSync ? { deferWorkspaceWarmup: true } : undefined,
        ));
      }

      let needsReauthIds: string[] = [];

      if (deferExternalSync) {
        const criticalSyncStartedAt = performance.now();
        const hasOAuthMcp = input.mcpServers.some((s) => s.enabled !== false && s.oauthEnabled);
        const immediateMcpRecords = hasOAuthMcp
          ? input.mcpServers.filter((s) => !s.oauthEnabled)
          : input.mcpServers;
        const { servers: immediateMcpServers, namesById } = await buildDshMcpServerSpecs(
          immediateMcpRecords,
          this.mcpOAuthManager,
        );
        this.mcpNamesById = namesById;
        batch.add(() =>
          manager.syncMcpServers(immediateMcpServers, { deferSseWait: true }).then((mcpSyncResult) => {
            if (mcpSyncResult && typeof mcpSyncResult === 'object') {
              if (mcpSyncResult.available === false) {
                console.warn('[DshBootstrap] syncMcpServers reported mcpManager unavailable');
              }
              const mcpErrors = Array.isArray(mcpSyncResult.errors) ? mcpSyncResult.errors : [];
              if (mcpErrors.length > 0) {
                console.warn(`[DshBootstrap] syncMcpServers reported ${mcpErrors.length} error(s): ${mcpErrors.join('; ')}`);
              }
            }
          }),
        );

        await batch.wait();

        if (generation !== this.lifecycleGeneration) return { success: false, changed: false, needsReauthMcpIds: [] };
        if (this.hostManager.isReady()) {
          this.initialConfigSynced = true;
        }
        console.log(
          `[DshStartup] stage=initial-config-synced reason=${reason} phaseMs=${Math.round(performance.now() - criticalSyncStartedAt)}`,
        );

        // Phase 2 (non-blocking): OAuth MCP token resolution, historical
        // workspace session attachment/warmup, and IM channel connections.
        if (agents && this.hostManager.isReady()) {
          const timer = setTimeout(() => {
            if (generation !== this.lifecycleGeneration || !this.hostManager.isReady()) return;
            void this.refreshAgentWorkspacesWithSessions().catch((error) => {
              console.warn('[DshBootstrap] Background agent workspace session sync failed:', error);
            });
          }, 150);
          timer.unref?.();
        }
        if (hasOAuthMcp) {
          void this.syncMcpServersOnly('startup-oauth-mcp');
        } else {
          this.mcpOAuthRefreshScheduler.updateTrackedServers([], []);
          this.notifyNeedsReauthMcpIds([], 'syncAllConfig');
        }

        if (input.imInstances && this.channelsBundleDir && this.channelsBridge.isReady()) {
          const { retained } = filterRetainedChannelInstances(input.imInstances);
          this.lastImInstances = retained;
          if (retained.length > 0) {
            void this.channelsBridge.syncInstances(retained).catch((error) => {
              console.warn('[DshBootstrap] Background IM channel sync failed:', error);
            });
          }
        }

        completed();
        return { success: true, changed: true, needsReauthMcpIds: [] };
      }

      const mcpSpecResult = await buildDshMcpServerSpecs(
        input.mcpServers,
        this.mcpOAuthManager,
      );
      this.mcpNamesById = mcpSpecResult.namesById;
      needsReauthIds = mcpSpecResult.needsReauthIds;
      const waitForServerName = options.waitForMcpServerId !== undefined
        ? mcpSpecResult.namesById.get(options.waitForMcpServerId)
        : undefined;
      let mcpServerConnected = false;
      batch.add(() =>
        manager.syncMcpServers(
          mcpSpecResult.servers,
          waitForServerName ? { waitForServerName } : undefined,
        ).then((mcpSyncResult) => {
          if (mcpSyncResult && typeof mcpSyncResult === 'object') {
            mcpServerConnected = mcpSyncResult.serverConnected === true;
            if (mcpSyncResult.available === false) {
              console.warn('[DshBootstrap] syncMcpServers reported mcpManager unavailable');
            }
            const mcpErrors = Array.isArray(mcpSyncResult.errors) ? mcpSyncResult.errors : [];
            if (mcpErrors.length > 0) {
              console.warn(`[DshBootstrap] syncMcpServers reported ${mcpErrors.length} error(s): ${mcpErrors.join('; ')}`);
            }
          }
        }),
      );

      await batch.wait();

      if (generation !== this.lifecycleGeneration) return { success: false, changed: false, needsReauthMcpIds: [] };
      this.mcpOAuthRefreshScheduler.updateTrackedServers(
        input.mcpServers.filter((s) => s.enabled && s.oauthEnabled).map((s) => s.id),
        needsReauthIds,
      );
      this.notifyNeedsReauthMcpIds(needsReauthIds, 'syncAllConfig');

      const { imInstances } = input;
      if (imInstances && this.channelsBundleDir && this.channelsBridge.isReady()) {
        batch.add(async () => {
          const synced = await this.channelsBridge.syncInstances(imInstances);
          this.lastImInstances = imInstances
            .filter((entry) => !synced.skippedRetiredPlatforms.includes(entry.platform))
            .map((entry) => ({
              platform: entry.platform as DshChannelInstanceConfig['platform'],
              instanceId: entry.instanceId ?? 'default',
              enabled: entry.enabled !== false,
              agentId: entry.agentId,
              cwd: entry.cwd,
              config: entry.config ?? {},
            }));
        });
        await batch.wait();
      }

      completed();
      if (generation === this.lifecycleGeneration && this.hostManager.isReady()) {
        this.initialConfigSynced = true;
      }

      return {
        success: true,
        changed: true,
        needsReauthMcpIds: needsReauthIds,
        ...(options.waitForMcpServerId !== undefined ? { mcpServerConnected } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[DshBootstrap] syncAllConfig failed:', message, `(reason=${reason})`);
      return {
        success: false, changed: false, needsReauthMcpIds: [], error: message,
      };
    }
  }

  openEcosystemWindow(authenticatedUrl: string): void {
    this.workbench.openWindow(authenticatedUrl);
  }

  closeEcosystemWindow(): void {
    this.workbench.dispose();
    this.previewWorkbench.dispose();
    this.closeCatalogClient();
    this.sessionExtensionRegistry.resetPluginSlots();
  }

  private async executeScheduledTask(
    task: ScheduledTask,
    signal: AbortSignal,
    runId: string,
  ): Promise<LobsterSchedulerRunResult> {
    signal.throwIfAborted();
    if (!this.started || !this.hostManager.isReady()) {
      await this.start();
    }
    if (this.initialSyncPromise) {
      await this.initialSyncPromise;
    }
    signal.throwIfAborted();
    if (this.lastInitialConfigSyncFn && !this.isReadyForTurns()) throw new Error(t('dshInitialConfigFailed'));

    return executeDshScheduledTask(
      {
        hostManager: this.hostManager,
        runtimeAdapter: this.runtimeAdapter,
        reconcileSession: this.options.reconcileSession,
        coworkStore: this.options.coworkStore,
        getDefaultCwd: this.options.getDefaultCwd,
        getSystemPrompt: this.options.getSystemPrompt,
        channelsBridge: this.channelsBridge,
        channelsBundleDir: this.channelsBundleDir,
      },
      task,
      signal,
      runId,
    );
  }
}
