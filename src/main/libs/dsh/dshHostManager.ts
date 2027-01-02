// Primary DeepSeek Harness (DSH) Host Process & Local Callback Bridge Manager.
//
// Owns:
// 1. Preparing LobsterAI's isolated App-Owned Profile (`<userData>/dsh-profile`)
//    and `dsh` CLI shim.
// 2. Running Electron Main's authenticated local loopback bridge for host tools
//    (Memory, Office, Browser, Credentials, Media, Decision),
//    tool pre-execution approval evaluation, and IM channel callbacks.
// 3. Spawning, supervising, authenticating (`DshTypertClient`), and auto-replaying
//    synced state (providers, MCP servers, skills policy, host tools) on restarts.
//
// Zero Electron imports — paths and executable are injected via options so this
// module stays directly testable under Node Vitest.

import { randomBytes, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { createInterface } from 'readline';

import type { SubagentCollaborationMode } from '../../../shared/agent/constants';
import {
  DEFAULT_DSH_PERMISSION_PRESET,
  DSH_BRIDGE_CUA_PATH,
  DSH_BRIDGE_DELIVERY_WITNESS_PATH,
  DSH_BRIDGE_SUBAGENT_BINDING_PATH,
  DSH_BRIDGE_WEB_SEARCH_PATH,
  DSH_CHANNELS_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DSH_HOST_PID_FILENAME,
  DSH_PROFILE_DIR_NAME,
  DSH_PROFILE_NAME,
  DshHostBundleEnvVar,
  DshHostIpcRoutePrefix,
  DshHostPhase,
  type DshMcpTransport,
  DshOpsAction,
  DshPermissionPreset,
  type DshProgressiveCapability,
  DshSearchPolicy,
  WORKSPACES_DIR_NAME,
} from '../../../shared/dshEngine/hostConstants';
import { DshProfileRecoveryState, isAutomaticBaseMode } from '../../../shared/dshEngine/pluginRecovery';
import type { McpToolFilter } from '../../../shared/mcp/toolFilter';
import { OpenClawEngineErrorCode } from '../../../shared/openclawEngine/constants';
import type {
  DiscoveredModel,
  ProviderConnectionTestRequest,
  ProviderConnectionTestResult,
} from '../../../shared/providers';
import type { LOBSTERAI_REQUEST_OPTIONS_VERSION } from '../../../shared/providers/lobsterAIRequestOptions';
import type { ModelRuntimeProfile } from '../../../shared/providers/modelRuntimeProfiles';
import type {
  ModelThinkingConfig,
  ModelThinkingLevel,
} from '../../../shared/providers/modelThinking';
import { EMAIL_SKILL_CONFIG_DIR_NAME } from '../../../shared/skills/constants';
import { clearDshHostPidRecord, writeDshHostPidRecord } from '../dshOrphanReaper';
import { DSH_NODE_EXEC_ARGV, DSH_RUNTIME_ENTRY_RELPATH } from '../dshRuntime';
import { LobsterHostIpcServer } from '../hostIpcServer';
import { isUsableLoopbackPort, probeSafeLoopbackPort } from '../loopbackListen';
import { isSocketBufferError, SOCKET_BUFFER_ERROR } from '../loopbackSelfTest';
import { withReadOnlyGitKeychain } from '../macGitKeychain';
import { removeTreeNoFollowSync } from '../removeTreeNoFollow';
import { PROCESS_START_TIMEOUT_MS, SupervisedProcess } from '../supervisedProcess';
import { ensureWin32AppStartingGuardScript } from '../win32AppStartingGuard';
import { logSocketPressure } from '../windowsSocketDiagnostics';
import { cuaTrialPatch } from './cuaExperiment';
import type { CuaPresentation } from './cuaPresentation';
import type { CuaSettings } from './cuaSettings';
import { createConfigRetry, isConfigConnectionReset } from './dshConfigRetry';
import {
  BundleDirectory, managedBundlePaths, type ManagedBundleSources, prefetchManagedBundles, prepareManagedBundles,
} from './dshManagedBundles';
import {
  type DshPluginModelCatalogSnapshot,
  extractDshPluginModels,
} from './dshPluginModelCatalog';
import { assertProfileDirectory } from './dshProfileFiles';
import {
  buildIsolatedDshBaseEnv,
  type DshNodeToolchain,
  ensureAppOwnedProfile,
  type EnsureAppOwnedProfileResult,
  isDisposableBaseProfile,
  prepareDshLaunchEntry,
  resolveLobsterDshProfileDir,
  shouldStripDshInheritedEnvKey,
  writeDshCliShim,
} from './dshProfileManager';
import { DshExtensionBootError, DshProfileRecovery, ExtensionBootDiagnostics } from './dshProfileRecovery';
import { checkBundle, checkChannelsHealth, checkHostHealth, DshProfileLinkLostError, DshStartupError } from './dshStartupChecks';
import { DshTypertClient } from './dshTypertClient';
import {
  backupAndQuarantineWorkspaceIndex,
  isWorkspaceRegistryStorageFailure,
  preserveLegacyWorkspaceStorage,
} from './dshWorkspaceIndexRecovery';
import { PluginRecovery } from './pluginRecovery';

const MAX_SAFE_DSH_PORT_RETRIES = 3;

export function isSafeDshLaunchUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    return isUsableLoopbackPort(port);
  } catch {
    return false;
  }
}

export const DshHostErrorCode = {
  HostStopping: 'host/stopping',
} as const;
export type DshHostErrorCode = typeof DshHostErrorCode[keyof typeof DshHostErrorCode];

export class DshHostStoppingError extends Error {
  readonly code = DshHostErrorCode.HostStopping;

  constructor(message = 'DSH host is stopping') {
    super(message);
    this.name = 'DshHostStoppingError';
  }
}

export function isDshHostStoppingError(error: unknown): boolean {
  if (error instanceof DshHostStoppingError) return true;
  if (!error || typeof error !== 'object') return false;
  return (error as { code?: unknown }).code === DshHostErrorCode.HostStopping;
}

export interface DshHostProviderModelSpec {
  id: string;
  name?: string;
  api?: DshHostProviderSpec['api'];
  baseURL?: string;
  contextWindow?: number;
  contextWindows?: Array<{ id: string; label?: string; contextWindow: number }>;
  contextWindowDefault?: string;
  maxTokens?: number;
  /** A fallback for normal requests only, not a declared model capability. */
  maxTokensIsDefault?: boolean;
  defaultMaxTokens?: number;
  /** Let DSH end the turn on truncation and fit the output budget to the available context. */
  nativeOutputLimit?: boolean;
  input?: Array<'text' | 'image'>;
  supportsImage?: boolean;
  reasoning?: boolean;
  thinkingLevelMap?: Partial<Record<ModelThinkingLevel, string | null>> | Record<string, string | null>;
  runtimeProfile?: ModelRuntimeProfile;
  thinkingConfig?: ModelThinkingConfig;
  requestOptionsVersion?: typeof LOBSTERAI_REQUEST_OPTIONS_VERSION;
  customParams?: Record<string, unknown>;
  compat?: Record<string, unknown>;
}

export interface DshHostProviderSpec {
  /** Set only by the desktop for its own plan proxy. Never read from a model override. */
  planProxyOrigin?: string;
  id: string;
  displayName?: string;
  catalogProvider?: string;
  api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';
  baseURL?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  models: DshHostProviderModelSpec[];
}

export interface DshHostMcpServerSpec {
  name: string;
  enabled?: boolean;
  transport: DshMcpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  toolFilter?: McpToolFilter;
  startupTimeoutMs?: number;
  toolCallTimeoutMs?: number;
}

export interface DshHostToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs?: number;
  deferLoading?: boolean;
  isConcurrencySafe?: boolean;
}

export interface DshHostSkillsPolicy {
  enabledIds?: string[] | null;
  disabledIds?: string[];
  extraDirs?: string[];
  skillsDir?: string;
  bundledDir?: string;
  bundledIds?: string[];
  modelHiddenIds?: string[];
}

export interface DshHostMemoryPolicy {
  enabled: boolean;
}

export interface DshHostWebAccessPolicy {
  webFetchEnabled: boolean;
  browserSearchEnabled?: boolean;
  blockedHostnames: string[];
  allowedHostnames?: string[];
  searchPolicy?: DshSearchPolicy;
  /** Whether LobsterAI's native browser tools are targeting the in-app isolated browser (safe for remote sessions). */
  remoteBrowserInApp?: boolean;
  /** Optional DeepSeek Messages search endpoint override (used in local mock E2E tests). */
  deepseekSearchBaseUrl?: string | null;
}

export interface DshHostAgentSkillSummary {
  id: string;
  name: string;
  description?: string;
}

export interface DshWorkspaceSessionRef {
  sessionId: string;
  cwd: string;
  updatedAt?: number;
}

export interface DshHostAgentSpec {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  presetId?: string;
  systemPrompt?: string;
  workingDirectory?: string;
  allowedSkillIds: string[] | null;
  hostCapabilities?: DshProgressiveCapability[];
  modelSelection?: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  };
  collaborationMode: SubagentCollaborationMode;
  allowAgentIds: string[];
  skillSummaries?: DshHostAgentSkillSummary[];
}

export interface DshSubagentAgentBinding {
  remoteRequestId?: string;
  childSessionId: string;
  parentDshSessionId: string;
  rootCoworkSessionId: string;
  targetAgentId: string;
  workspaceDir?: string;
  createdAt?: number;
}

export type DshBridgeSubagentBindingRequest =
  | {
    action: 'set';
    remoteRequestId?: string;
    childSessionId: string;
    parentDshSessionId: string;
    rootCoworkSessionId: string;
    targetAgentId: string;
  }
  | {
    action: 'delete';
    childSessionId: string;
  };

export type DshBridgeSubagentBindingHandler = (
  request: DshBridgeSubagentBindingRequest,
) => Promise<void> | void;

export interface DshHostSessionContext {
  desktopComputerUse?: boolean;
  sessionTitle?: { channelTitle?: string; desktopTitle: string };
  remoteAllowedAgentIds?: readonly string[] | null;
  remoteRequestId?: string | null;
  sessionId: string;
  userQuestionsDisabled?: boolean;
  skipTodoUpdates?: boolean;
  sideChat?: boolean;
  goalToolsEnabled?: boolean;
  agentId?: string;
  coworkSessionId?: string;
  activeRunId?: string | null;
  traceId?: string;
  requestId?: string;
  workspaceDir?: string;
  allowedSkillIds?: string[] | null;
  selectedSkillIds?: string[] | null;
  customSystemPrompt?: string;
  officeAgentPrompt?: string;
  mediaTurnInstruction?: string;
  imDeliveryInstruction?: string;
  /** Only a local user continuation in a scheduled task's run conversation. */
  scheduleFollowUpId?: string | null;
  executionMode?: string;
  memoryEnabled?: boolean;
  permissionPreset?: DshPermissionPreset;
  permissionPresetExplicit?: boolean;
  unlockedCapabilities?: DshProgressiveCapability[];
  contextWindowSelection?: string | null;
  contextWindowOverride?: number | null;
  unbind?: boolean;
}

export interface DshBridgeToolExecuteRequest {
  remoteRequestId?: string;
  signal?: AbortSignal;
  toolName: string;
  args: Record<string, unknown>;
  callId?: string;
  sessionId?: string;
  agentId: string;
  coworkSessionId?: string;
  workspaceDir?: string;
}

export type DshBridgeToolHandler = (
  request: DshBridgeToolExecuteRequest,
) => Promise<unknown> | unknown;

interface DshBridgeTool {
  execute: DshBridgeToolHandler;
}

export interface DshBridgeApprovalEvaluateRequest {
  requiresPluginApproval?: boolean;
  pwshArgumentsAttested?: boolean;
  remoteRequestId?: string;
  toolName: string;
  args: unknown;
  callId?: string;
  sessionId?: string;
  agentId: string;
  coworkSessionId?: string;
  effectiveWorkdir?: string;
  executionMode?: string;
  permissionPreset?: DshPermissionPreset;
}

function parseWorkspaceDeletion(value: unknown): DshApprovalCallContext['workspaceDeletion'] {
  if (!value || typeof value !== 'object') return;
  const { targets, recursive, fingerprint } = value as Record<string, unknown>;
  if (Array.isArray(targets) && targets.length > 0 && targets.length <= 32
    && targets.every(target => typeof target === 'string') && typeof recursive === 'boolean'
    && typeof fingerprint === 'string' && /^[a-f0-9]{64}$/u.test(fingerprint)) {
    return { targets, recursive, fingerprint };
  }
}

export interface DshApprovalCallContext {
  requiresPluginApproval?: boolean;
  pwshArgumentsAttested?: boolean;
  bashArgumentsAttested?: boolean;
  fsArgumentsAttested?: boolean;
  workspaceDeletion?: { targets: string[]; recursive: boolean; fingerprint: string };
  effectiveWorkdir?: string;
  nativeSessionId?: string;
  coworkSessionId?: string;
  toolName: string;
  args: Record<string, unknown>;
  permissionPreset?: DshPermissionPreset;
  recordedAt: number;
}

export type DshBridgeApprovalDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason?: string }
  | { kind: 'ask'; reason?: string }
  | { kind: 'cancel' }
  | { kind: 'passthrough' };

export type DshBridgeApprovalEvaluator = (
  request: DshBridgeApprovalEvaluateRequest,
) => Promise<DshBridgeApprovalDecision> | DshBridgeApprovalDecision;

export type DshBridgeChannelEventHandler = (payload: Record<string, unknown>) => Promise<unknown> | unknown;

export interface DshBridgeWebSearchSource {
  url: string;
  title?: string;
  snippet?: string;
  publishedAt?: string;
}

export interface DshBridgeWebSearchRequest {
  query: string;
  maxResults?: number;
  signal?: AbortSignal;
}

export interface DshBridgeWebSearchResult {
  query: string;
  engine?: string;
  sources: DshBridgeWebSearchSource[];
  duration?: number;
}

export type DshBridgeWebSearchHandler = (
  request: DshBridgeWebSearchRequest,
) => Promise<DshBridgeWebSearchResult> | DshBridgeWebSearchResult;

export interface DshBridgeDeliveryWitnessPathEntry {
  filePath: string;
  existedBefore: boolean;
}

export interface DshBridgeDeliveryWitnessRequest {
  remoteRequestId?: string;
  coworkSessionId?: string;
  sessionId?: string;
  agentId: string;
  callId?: string;
  toolName: string;
  paths: DshBridgeDeliveryWitnessPathEntry[];
}

export type DshBridgeDeliveryWitnessHandler = (
  request: DshBridgeDeliveryWitnessRequest,
) => Promise<unknown> | unknown;

export interface DshHostStatus {
  phase: DshHostPhase;
  channelsUnavailable?: boolean;
  profileRecovery?: DshProfileRecoveryState;
  origin: string | null;
  authenticatedWebUrl: string | null;
  pid: number | null;
  runtimeVersion: string | null;
  profileDir: string;
  dshHomeDir: string;
  cliShimPath: string | null;
  lastError: string | null;
  startupErrorCode?: OpenClawEngineErrorCode;
  startedAt: number | null;
  restartCount: number;
}

interface DshRestartOptions {
  beforeStop?: () => Promise<() => Promise<void>>;
  restorePlugins?: boolean;
  repairProfile?: boolean;
}

export interface DshChildEnvAdditions {
  timeZone?: string;
  nodeShimDir?: string | null;
  npmBinDir?: string | null;
  prependPathDirs?: readonly string[];
  appendPathDirs?: readonly string[];
  extraEnv?: Record<string, string | undefined>;
}

export interface DshHostManagerOptions {
  cuaSettings?: CuaSettings;
  presentation?: CuaPresentation;
  /** Electron userData directory (e.g. `app.getPath('userData')`). */
  userDataDir: string;
  /** Bundled DSH runtime directory containing `lib/bin.js` and `node_modules/`. */
  runtimeDir: string;
  /** Bundled `@lobsterai/dsh-bundle` directory. */
  hostBundleDir: string;
  /** Optional bundled `@lobsterai/dsh-channels` directory. */
  channelsBundleDir?: string | null;
  /** Path to LobsterAI's `SKILLs` directory. */
  skillsDir: string;
  /** Optional directory storing decoupled email skill credentials (`accounts.json` / `.env`). */
  emailConfigDir?: string;
  /** Path to Electron (or Node in tests) executable used with `ELECTRON_RUN_AS_NODE=1`. */
  executablePath: string;
  /** Optional fallback IANA timezone when `TZ` is unset in the inherited environment. */
  timeZone?: string;
  /** Optional directory containing Electron-backed `node`/`npm`/`npx` shims, prepended to PATH. */
  nodeShimDir?: string | null;
  /** Optional bundled npm bin directory used by Windows `npm.cmd`/`npx.cmd` shims. */
  npmBinDir?: string | null;
  /** Optional callback resolving Electron/bundled runtime PATH and env additions at spawn time. */
  resolveChildEnvAdditions?: () => DshChildEnvAdditions;
  /** Optional stable instance ID sent via `X-LobsterAI-Instance`. */
  instanceId?: string;
  /** Search routing policy passed to `@lobsterai/dsh-bundle`. */
  searchPolicy?: DshSearchPolicy;
  /** Boot timeout in ms (default 90_000 on Windows, 45_000 elsewhere). */
  bootTimeoutMs?: number;
  /** Max automatic crash restarts before entering Failed phase (default 3). */
  maxAutoRestarts?: number;
  /** Optional pre-built client (useful in unit tests). */
  clientFactory?: () => DshTypertClient;
  /** Optional Node/npm/Git toolchain for bundled pnpm lifecycle scripts and Git plugins. */
  nodeToolchainSource?: () => DshNodeToolchain | null;
  /** Optional static Node/npm/Git toolchain shims passed to the bundled pnpm launcher. */
  nodeToolchain?: DshNodeToolchain | null;
  /** Optional base environment override (defaults to `process.env`; useful in tests). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Set true in pure Node tests when running plain node instead of Electron binary. */
  skipElectronRunAsNode?: boolean;
  /** Optional resolver returning runtime PATH dirs and env vars at spawn time (e.g. Node/npx shims, Python runtime). */
  resolveRuntimeEnv?: () => {
    prependPathDirs?: string[];
    extraPathDirs?: string[];
    extraEnv?: Record<string, string>;
  };
  /** Additional PATH entries prepended after the bundled package-manager directory. */
  prependPathDirs?: string[];
  /** Additional PATH entries appended as runtime fallbacks (e.g. bundled Electron Node/npx shims). */
  extraPathDirs?: string[];
  /** Additional non-DSH runtime environment variables merged into the DSH child env. */
  extraEnv?: Record<string, string>;
  /** Optional shared main-process IPC server (Named Pipe / UDS) hosting `/dsh-bridge/*`. */
  hostIpcServer?: LobsterHostIpcServer;
}

const DEFAULT_BOOT_TIMEOUT_MS = 45_000;
const DEFAULT_WINDOWS_BOOT_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_AUTO_RESTARTS = 3;
const MAX_BRIDGE_BODY_BYTES = 32 * 1024 * 1024;
const BRIDGE_KEEPALIVE_MS = 30_000;
const LAUNCH_URL_PATTERN = /dsh web:\s*(https?:\/\/\S+)/;

export class DshHostBootTimeoutError extends Error {
  constructor(timeoutMs: number, stderr: string) {
    super(`DSH host boot timed out after ${timeoutMs}ms.\nSTDERR:\n${stderr.slice(-2000)}`);
    this.name = 'DshHostBootTimeoutError';
  }
}

export function resolveDefaultDshBootTimeoutMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32' ? DEFAULT_WINDOWS_BOOT_TIMEOUT_MS : DEFAULT_BOOT_TIMEOUT_MS;
}

function sanitizeCompileCacheSegment(runtimeVersion: string | null | undefined): string {
  const cleaned = (runtimeVersion ?? '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_');
  return cleaned.length > 0 ? cleaned : 'default';
}

function resolveSystemTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.trim().length > 0 ? tz.trim() : undefined;
  } catch {
    return undefined;
  }
}

function mergeEnvPathEntries(
  existingPath: string | undefined,
  prependDirs: readonly string[],
  appendDirs: readonly string[],
): string | undefined {
  const seen = new Set<string>();
  const merged: string[] = [];
  const normalize = (entry: string): string => (
    process.platform === 'win32'
      ? entry.toLowerCase().replace(/[\\/]+$/, '')
      : entry.replace(/\/+$/, '') || '/'
  );
  const add = (raw: string | undefined): void => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    const key = normalize(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(trimmed);
  };

  for (const dir of prependDirs) add(dir);
  for (const entry of (existingPath ?? '').split(path.delimiter)) add(entry);
  for (const dir of appendDirs) add(dir);

  return merged.length > 0 ? merged.join(path.delimiter) : existingPath;
}

function resolvePackagedDshRuntimeDir(resourcesDir: string): string {
  const asarRuntimeDir = path.join(resourcesDir, 'app.asar', 'dsh-runtime');
  if (fs.existsSync(path.join(asarRuntimeDir, ...DSH_RUNTIME_ENTRY_RELPATH.split('/')))) {
    return asarRuntimeDir;
  }
  const unpackedRuntimeDir = path.join(resourcesDir, 'dsh-runtime');
  if (fs.existsSync(path.join(unpackedRuntimeDir, ...DSH_RUNTIME_ENTRY_RELPATH.split('/')))) {
    return unpackedRuntimeDir;
  }
  return asarRuntimeDir;
}

/**
 * Resolve runtime and bundle directories for packaged vs dev layouts.
 */
export function resolveBundledDshPaths(options: {
  isPackaged: boolean;
  appRootDir: string;
  resourcesDir?: string;
}): {
  runtimeDir: string;
  hostBundleDir: string;
  channelsBundleDir: string | null;
} {
  const baseDir = options.isPackaged && options.resourcesDir
    ? path.join(options.resourcesDir, 'app.asar')
    : options.appRootDir;
  const runtimeDir = options.isPackaged && options.resourcesDir
    ? resolvePackagedDshRuntimeDir(options.resourcesDir)
    : path.join(options.appRootDir, 'vendor', 'dsh-runtime', 'current');
  const hostBundleDir = path.join(baseDir, BundleDirectory.Root, BundleDirectory.Host);
  const candidateChannels = path.join(baseDir, BundleDirectory.Root, BundleDirectory.Channels);
  const channelsBundleDir = options.isPackaged || fs.existsSync(path.join(candidateChannels, 'package.json'))
    ? candidateChannels
    : null;
  return { runtimeDir, hostBundleDir, channelsBundleDir };
}

/**
 * Build a strictly isolated environment for LobsterAI's embedded DSH child
 * process so a co-installed standalone native DSH (using `~/.dsh`, `~/.agents`,
 * or exported `DSH_*` / `DEEPSEEK_API_KEY` / pnpm/npm config env vars) never
 * interferes with LobsterAI, and LobsterAI never mutates the user's standalone
 * DSH data or plugins.
 */
export function buildIsolatedDshChildEnv(params: {
  baseEnv?: NodeJS.ProcessEnv;
  dshHomeDir: string;
  bridgeUrl: string;
  bridgeSecret: string;
  hostIpcSocketPath?: string;
  workspacesDir: string;
  skillsDir: string;
  emailAccountsPath?: string;
  emailEnvPath?: string;
  searchPolicy: DshSearchPolicy;
  runtimeDir?: string;
  runtimeVersion?: string | null;
  executablePath?: string;
  timeZone?: string;
  nodeShimDir?: string | null;
  npmBinDir?: string | null;
  prependPathDirs?: readonly string[];
  appendPathDirs?: readonly string[];
  extraPathDirs?: readonly string[];
  extraEnv?: Record<string, string | undefined>;
  instanceId?: string;
  skipElectronRunAsNode?: boolean;
}, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env = buildIsolatedDshBaseEnv({
    baseEnv: params.baseEnv,
    dshHomeDir: params.dshHomeDir,
    skipElectronRunAsNode: params.skipElectronRunAsNode,
  });

  const extraEnvPathDirs: string[] = [];
  if (params.extraEnv) {
    for (const [key, value] of Object.entries(params.extraEnv)) {
      if (value === undefined) continue;
      if (shouldStripDshInheritedEnvKey(key)) continue;
      if (key.toLowerCase() === 'path') {
        extraEnvPathDirs.push(...value.split(path.delimiter));
        continue;
      }
      env[key] = value;
    }
  }

  const normalizedSkillsRoot = params.skillsDir.replace(/\\/g, '/');

  env[DshHostBundleEnvVar.BridgeUrl] = params.bridgeUrl;
  env[DshHostBundleEnvVar.BridgeSecret] = params.bridgeSecret;
  if (params.hostIpcSocketPath?.trim()) {
    env[DshHostBundleEnvVar.HostIpcSocket] = params.hostIpcSocketPath.trim();
    env[DshHostBundleEnvVar.HostIpcSecret] = params.bridgeSecret;
  }
  env[DshHostBundleEnvVar.WorkspacesDir] = params.workspacesDir;
  env[DshHostBundleEnvVar.SkillsDir] = params.skillsDir;
  env.SKILLS_ROOT = normalizedSkillsRoot;
  env.LOBSTERAI_SKILLS_ROOT = normalizedSkillsRoot;
  env[DshHostBundleEnvVar.SearchPolicy] = params.searchPolicy;
  if (params.emailAccountsPath?.trim()) {
    env.EMAIL_ACCOUNTS_PATH = params.emailAccountsPath.trim();
  }
  if (params.emailEnvPath?.trim()) {
    env.EMAIL_ENV_PATH = params.emailEnvPath.trim();
  }

  if (params.executablePath?.trim()) {
    env.LOBSTERAI_ELECTRON_PATH = params.executablePath.trim();
  }
  if (params.npmBinDir?.trim()) {
    env.LOBSTERAI_NPM_BIN_DIR = params.npmBinDir.trim();
  }
  if (!env.TZ?.trim()) {
    const resolvedTz = params.timeZone?.trim() || resolveSystemTimeZone();
    if (resolvedTz) {
      env.TZ = resolvedTz;
    }
  }
  if (params.instanceId) {
    env[DshHostBundleEnvVar.InstanceId] = params.instanceId;
  }
  if (!env.NODE_COMPILE_CACHE?.trim()) {
    env.NODE_COMPILE_CACHE = path.join(
      params.dshHomeDir,
      'cache',
      'node-compile-cache',
      sanitizeCompileCacheSegment(params.runtimeVersion),
    );
  }

  // libuv initializes the pool before the ESM entrypoint. Only enlarge the
  // development host's default, and let the loader remove it before spawning tools.
  if (platform === 'win32' && params.runtimeDir && !/(?:^|[\\/])app\.asar(?:\.unpacked)?[\\/]/i.test(params.runtimeDir)
    && !Object.keys(env).some(key => key.toUpperCase() === 'UV_THREADPOOL_SIZE')) {
    env.UV_THREADPOOL_SIZE = '16';
    env[DshHostBundleEnvVar.StartupPool] = env.UV_THREADPOOL_SIZE;
  }

  const prependPathDirs: string[] = [];
  if (params.runtimeDir) {
    const pmDir = path.join(params.runtimeDir, 'package-manager');
    if (fs.existsSync(pmDir)) {
      prependPathDirs.push(pmDir);
    }
  }
  if (params.nodeShimDir?.trim()) {
    prependPathDirs.push(params.nodeShimDir.trim());
  }
  if (params.prependPathDirs) {
    prependPathDirs.push(...params.prependPathDirs);
  }

  const appendPathDirs: string[] = [];
  if (params.appendPathDirs) {
    appendPathDirs.push(...params.appendPathDirs);
  }
  if (params.extraPathDirs) {
    appendPathDirs.push(...params.extraPathDirs);
  }
  if (extraEnvPathDirs.length > 0) {
    appendPathDirs.push(...extraEnvPathDirs);
  }

  if (prependPathDirs.length > 0 || appendPathDirs.length > 0) {
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    env[pathKey] = mergeEnvPathEntries(env[pathKey], prependPathDirs, appendPathDirs);
  }
  return env;
}

export class DshHostManager extends EventEmitter {
  private readonly options: DshHostManagerOptions;
  private readonly dshHomeDir: string;
  private readonly hostPidFilePath: string;
  private readonly profileDir: string;
  private readonly workspacesDir: string;
  private readonly emailConfigDir: string;
  private bridgeSecret: string;

  private phase: DshHostPhase = DshHostPhase.Stopped;
  private child: SupervisedProcess | null = null;
  private client: DshTypertClient | null = null;
  private ownedHostIpcServer: LobsterHostIpcServer | null = null;
  private hostIpcSocketPath = '';
  private bridgeUrl = '';
  private authenticatedWebUrl: string | null = null;
  private origin: string | null = null;
  private cliShimPath: string | null = null;
  private runtimeVersion: string | null = null;
  private lastError: string | null = null;
  private startupErrorCode?: OpenClawEngineErrorCode;
  private bootDiagnostics?: ExtensionBootDiagnostics;
  private readonly activeHostBundleDir: string;
  private activeChannelsBundleDir: string | null = null;
  private channelsUnavailable = false;
  private workspaceStorageFailureDetected = false;
  private startedAt: number | null = null;
  private restartCount = 0;
  private stopping = false;
  private startPromise: Promise<void> | null = null;
  private restartPromise: Promise<void> | null = null;
  private drainPreviousHost?: () => Promise<void>;
  private stopPromise: Promise<void> | null = null;
  private terminatingChild: SupervisedProcess | null = null;
  private childExitDeadline = 0;
  private disconnectedAt: number | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly bridgeCalls = new Map<string, AbortController>();
  private readonly cancelledCalls = new Set<string>();

  hasPendingBridgeCalls(): boolean { return this.bridgeCalls.size > 0; }

  private readonly bridgeTools = new Map<string, DshBridgeTool>();
  private fallbackBridgeTool: DshBridgeTool | null = null;
  private approvalEvaluator: DshBridgeApprovalEvaluator | null = null;
  private channelEventHandler: DshBridgeChannelEventHandler | null = null;
  private subagentBindingHandler: DshBridgeSubagentBindingHandler | null = null;
  private webSearchHandler: DshBridgeWebSearchHandler | null = null;
  private deliveryWitnessHandler: DshBridgeDeliveryWitnessHandler | null = null;

  // Cached sync payloads replayed automatically after any restart.
  private lastProvidersPayload: {
    providers: DshHostProviderSpec[];
    virtualAliases?: Record<string, { provider: string; model: string }>;
  } | null = null;
  private syncedProviderIds = new Set<string>();
  private knownPluginModelProviderIds = new Set<string>();
  private pluginModelsCache: DshPluginModelCatalogSnapshot | null = null;
  private pluginModelsInFlight: Promise<DshPluginModelCatalogSnapshot> | null = null;
  private static readonly PLUGIN_MODELS_CACHE_TTL_MS = 10_000;
  private lastMcpServers: DshHostMcpServerSpec[] | null = null;
  private lastSkillsPolicy: DshHostSkillsPolicy | null = null;
  private lastMemoryPolicy: DshHostMemoryPolicy | null = null;
  private lastWebAccessPolicy: DshHostWebAccessPolicy | null = null;
  private lastHostTools: DshHostToolDescriptor[] | null = null;
  private lastAgentSync: {
    agents: DshHostAgentSpec[];
    workspaceDirectories?: string[];
    knownSessions?: DshWorkspaceSessionRef[];
  } | null = null;
  private readonly lastSubagentBindings = new Map<string, DshSubagentAgentBinding>();
  private lastPermissionPreset: DshPermissionPreset = DEFAULT_DSH_PERMISSION_PRESET;
  private readonly lastSessionPermissionPresets = new Map<string, DshPermissionPreset>();
  private readonly approvalCallContexts = new Map<string, DshApprovalCallContext>();

  readonly pluginRecovery: PluginRecovery;
  private launchProfile: string = DSH_PROFILE_NAME;
  private profileRecovery?: DshProfileRecoveryState;
  private temporaryProfile?: { dir: string; identity: fs.BigIntStats };

  constructor(options: DshHostManagerOptions) {
    super();
    this.options = options;
    this.dshHomeDir = path.join(options.userDataDir, DSH_PROFILE_DIR_NAME);
    this.activeHostBundleDir = managedBundlePaths(this.dshHomeDir).host;
    this.hostPidFilePath = path.join(this.dshHomeDir, DSH_HOST_PID_FILENAME);
    this.profileDir = resolveLobsterDshProfileDir(this.dshHomeDir);
    this.pluginRecovery = new PluginRecovery(this.profileDir, () => isAutomaticBaseMode(this.profileRecovery));
    this.workspacesDir = path.join(options.userDataDir, WORKSPACES_DIR_NAME);
    this.emailConfigDir = options.emailConfigDir ?? path.join(options.userDataDir, EMAIL_SKILL_CONFIG_DIR_NAME);
    this.bridgeSecret = randomBytes(32).toString('hex');
  }

  isBaseProfile(): boolean {
    return this.launchProfile !== DSH_PROFILE_NAME;
  }

  createStagingHost(userDataDir: string): DshHostManager {
    const { runtimeDir, executablePath, hostBundleDir, channelsBundleDir, skipElectronRunAsNode } = this.options;
    return new DshHostManager({
      userDataDir, runtimeDir, executablePath, hostBundleDir, channelsBundleDir, skipElectronRunAsNode,
      skillsDir: path.join(userDataDir, 'skills'), maxAutoRestarts: 0,
      baseEnv: {
        HOME: userDataDir, USERPROFILE: userDataDir, TMPDIR: userDataDir, TEMP: userDataDir, TMP: userDataDir,
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: process.env.LANG,
        npm_config_ignore_scripts: 'true', pnpm_config_ignore_scripts: 'true',
      },
    });
  }

  get cuaSettings() { return this.options.cuaSettings; }

  getStatus(): DshHostStatus {
    return {
      phase: this.phase,
      ...(this.channelsUnavailable ? { channelsUnavailable: true } : {}),
      profileRecovery: this.profileRecovery,
      origin: this.origin,
      authenticatedWebUrl: this.authenticatedWebUrl,
      pid: this.child?.pid ?? null,
      runtimeVersion: this.runtimeVersion,
      profileDir: this.profileDir,
      dshHomeDir: this.dshHomeDir,
      cliShimPath: this.cliShimPath,
      lastError: this.lastError,
      startupErrorCode: this.startupErrorCode,
      startedAt: this.startedAt,
      restartCount: this.restartCount,
    };
  }

  getAuthenticatedWebUrl(): string | null {
    return this.authenticatedWebUrl;
  }

  getClient(): DshTypertClient {
    if (!this.client || this.phase !== DshHostPhase.Ready) {
      throw new Error(`DSH host is not ready (phase=${this.phase})`);
    }
    return this.client;
  }

  isReady(): boolean {
    return this.phase === DshHostPhase.Ready && this.client !== null && this.client.isConnected();
  }

  hasLiveHost(): boolean {
    return this.phase === DshHostPhase.Ready && this.client !== null && this.child !== null;
  }

  isStopping(): boolean {
    return this.stopping || this.stopPromise !== null;
  }

  /** Only the bounded wait for a signalled child may borrow quit time. */
  getPendingExitMs(): number {
    return this.stopping && this.terminatingChild && !this.terminatingChild.closed
      ? Math.max(0, this.childExitDeadline - performance.now())
      : 0;
  }

  getDisconnectedAt(): number | null {
    return this.disconnectedAt;
  }

  private setDisconnectedAt(value: number | null): void {
    if (this.disconnectedAt === value) return;
    this.disconnectedAt = value;
    this.emit('connectionChange');
  }

  /**
   * Ensures LobsterAI's App-Owned Profile manifest and managed bundle symlinks
   * (`@lobsterai/dsh-bundle`, `@lobsterai/dsh-channels`) remain intact after
   * external package-manager operations such as `dsh plugin add/remove`.
   */
  ensureProfileIntegrity(): EnsureAppOwnedProfileResult {
    if (this.phase === DshHostPhase.Stopped || this.phase === DshHostPhase.Failed) {
      this.prepareBundleCopies(false);
    }
    return ensureAppOwnedProfile({
      profileDir: path.join(this.dshHomeDir, 'profiles', this.launchProfile),
      hostBundleDir: this.activeHostBundleDir,
      channelsBundleDir: this.activeChannelsBundleDir,
    });
  }

  /**
   * Call an owner-authenticated HTTP RPC route registered by a DSH plugin.
   */
  async callPluginRpc<TResult = Record<string, unknown>>(
    routePath: string,
    action: string,
    payload?: unknown,
    signal?: AbortSignal,
  ): Promise<TResult> {
    return this.getClient().callPluginRpc<TResult>(routePath, action, payload, signal);
  }

  getNodeToolchain(): DshNodeToolchain | null {
    return this.options.nodeToolchain ?? null;
  }

  registerBridgeToolHandler(toolName: string, handler: DshBridgeToolHandler): () => void {
    const tool = { execute: handler };
    this.bridgeTools.set(toolName, tool);
    return () => {
      if (this.bridgeTools.get(toolName) === tool) {
        this.bridgeTools.delete(toolName);
      }
    };
  }

  setFallbackBridgeToolHandler(handler: DshBridgeToolHandler | null): void {
    this.fallbackBridgeTool = handler ? { execute: handler } : null;
  }

  setApprovalEvaluator(evaluator: DshBridgeApprovalEvaluator | null): void {
    this.approvalEvaluator = evaluator;
  }

  setChannelEventHandler(handler: DshBridgeChannelEventHandler | null): void {
    this.channelEventHandler = handler;
  }

  private remoteToolGuard?: (sessionId: string, requestId: string, agentId: string, nativeId?: string) => void;

  setRemoteToolGuard(guard: (sessionId: string, requestId: string, agentId: string, nativeId?: string) => void): void {
    this.remoteToolGuard = guard;
  }

  setSubagentBindingHandler(handler: DshBridgeSubagentBindingHandler | null): void {
    this.subagentBindingHandler = handler;
  }

  setWebSearchHandler(handler: DshBridgeWebSearchHandler | null): void {
    this.webSearchHandler = handler;
  }

  setDeliveryWitnessHandler(handler: DshBridgeDeliveryWitnessHandler | null): void {
    this.deliveryWitnessHandler = handler;
  }

  /**
   * Ensure the DSH host is started, authenticated, and healthy. Concurrent
   * callers share a single in-flight boot promise.
   */
  async start(): Promise<void> {
    if (this.stopPromise) throw new DshHostStoppingError();
    if (this.restartPromise) return this.restartPromise;
    if (this.isReady()) return;
    if (this.startPromise) return this.startPromise;
    const owner = this.client;
    if (owner && this.hasLiveHost()) {
      try {
        return await owner.waitUntilConnected();
      } catch (error) {
        // Only the supervisor may retire this owner. Join its replacement if it exited.
        if (this.stopping || this.phase === DshHostPhase.Failed || this.client === owner) throw error;
        return this.start();
      }
    }
    if (this.child) throw new Error('Waiting for the previous DSH host to exit');
    this.stopping = false;
    this.startPromise = this.doStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async restart(options: DshRestartOptions = {}): Promise<void> {
    if (this.stopPromise) throw new DshHostStoppingError();
    if (this.restartPromise) return this.restartPromise;
    this.stopping = false;
    this.restartPromise = (async () => {
      await this.startPromise?.catch((): void => undefined);
      const drain = options.beforeStop ? await options.beforeStop() : undefined;
      if (drain && !this.drainPreviousHost) this.drainPreviousHost = drain;
      this.setPhase(DshHostPhase.Restarting);
      const retiring = this.child?.pid;
      const start = performance.now();
      await this.stopProcessOnly(drain ? 30_000 : undefined);
      if (drain) console.info('[DshDesktopStop] Previous service exited', {
        pid: retiring, elapsedMs: Math.round(performance.now() - start),
      });
      this.restartCount = 0;
      if (!this.stopping) await this.doStart(options);
    })().finally(() => { this.restartPromise = null; });
    return this.restartPromise;
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    if (this.phase === DshHostPhase.Starting) this.child?.kill('SIGTERM');
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.stopPromise = (async () => {
      await (this.restartPromise ?? this.startPromise)?.catch((): void => undefined);
      await this.stopProcessOnly();
      await this.stopBridgeServer();
      this.invalidatePluginModelsCache();
      this.setDisconnectedAt(null);
      this.launchProfile = DSH_PROFILE_NAME;
      this.profileRecovery = undefined;
      this.setPhase(DshHostPhase.Stopped);
    })().finally(() => { this.stopPromise = null; });
    return this.stopPromise;
  }

  /** Account transitions rebuild these values from the new account after the host stops. */
  clearAccountReplayState(): void {
    this.lastProvidersPayload = null;
    this.lastMcpServers = null;
    this.lastSkillsPolicy = null;
    this.lastMemoryPolicy = null;
    this.lastWebAccessPolicy = null;
    this.lastHostTools = null;
    this.lastAgentSync = null;
    this.lastSubagentBindings.clear();
    this.lastSessionPermissionPresets.clear();
    this.approvalCallContexts.clear();
  }

  // ── Live Host Sync Operations ──────────────────────────────────────────────

  invalidatePluginModelsCache(): void {
    this.pluginModelsCache = null;
    this.pluginModelsInFlight = null;
  }

  getSyncedProviderIds(): ReadonlySet<string> {
    return this.syncedProviderIds;
  }

  hasSyncedProviders(): boolean {
    return this.lastProvidersPayload !== null;
  }

  isKnownPluginModelProvider(providerId: string): boolean {
    const normalized = providerId.trim().toLowerCase();
    return normalized.length > 0 && this.knownPluginModelProviderIds.has(normalized);
  }

  async listPluginModels(options?: { forceRefresh?: boolean }): Promise<DshPluginModelCatalogSnapshot> {
    if (!this.isReady()) {
      return { groups: [], models: [], failures: [], fetchedAt: Date.now() };
    }
    const forceRefresh = options?.forceRefresh === true;
    const now = Date.now();
    if (
      !forceRefresh
      && this.pluginModelsCache
      && now - this.pluginModelsCache.fetchedAt < DshHostManager.PLUGIN_MODELS_CACHE_TTL_MS
    ) {
      return this.pluginModelsCache;
    }
    if (!forceRefresh && this.pluginModelsInFlight) {
      return this.pluginModelsInFlight;
    }

    const fetchTask = (async (): Promise<DshPluginModelCatalogSnapshot> => {
      const rawCatalog = await this.getClient().getModelCatalog();
      const snapshot = extractDshPluginModels(rawCatalog, this.syncedProviderIds, {
        fetchedAt: Date.now(),
      });
      for (const group of snapshot.groups) {
        this.knownPluginModelProviderIds.add(group.providerId.toLowerCase());
      }
      this.pluginModelsCache = snapshot;
      return snapshot;
    })().finally(() => {
      if (this.pluginModelsInFlight === fetchTask) {
        this.pluginModelsInFlight = null;
      }
    });

    this.pluginModelsInFlight = fetchTask;
    return fetchTask;
  }

  async listAgentPresets(): Promise<Array<{
    id: string;
    name?: string;
    description?: string;
    order?: number;
    broken?: string;
    isDefault: boolean;
  }>> {
    if (!this.isReady()) return [];
    const res = await this.getClient().listAgentPresets();
    return Array.isArray(res?.presets) ? res.presets : [];
  }

  async listPluginSkills(cwd?: string): Promise<Array<{
    name: string;
    description: string;
    provider: string;
    source?: string;
    path?: string;
    modelInvocable: boolean;
    userInvocable: boolean;
  }>> {
    if (!this.isReady()) return [];
    const res = await this.getClient().callOps<{
      skills?: Array<{
        name: string;
        description: string;
        provider: string;
        source?: string;
        path?: string;
        modelInvocable: boolean;
        userInvocable: boolean;
      }>;
    }>(DshOpsAction.ListPluginSkills, cwd ? { cwd } : {});
    return Array.isArray(res?.skills) ? res.skills : [];
  }

  private applySyncProvidersResult(result: Record<string, unknown> | null | undefined): void {
    if (!result || typeof result !== 'object') return;
    if (Array.isArray(result.registeredRoutes)) {
      this.syncedProviderIds = new Set(
        result.registeredRoutes
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim()),
      );
      this.invalidatePluginModelsCache();
    }
    if (Array.isArray(result.skippedConflicts) && result.skippedConflicts.length > 0) {
      const conflicts = result.skippedConflicts.filter((id): id is string => typeof id === 'string');
      if (conflicts.length > 0) {
        console.warn(
          `[DshHostManager] Skipped provider route(s) already owned by another DSH plugin: ${conflicts.join(', ')}`,
        );
      }
    }
  }

  async syncProviders(payload: {
    providers: DshHostProviderSpec[];
    virtualAliases?: Record<string, { provider: string; model: string }>;
  }): Promise<Record<string, unknown>> {
    this.lastProvidersPayload = payload;
    this.syncedProviderIds = new Set(
      payload.providers
        .map((provider) => provider.id.trim())
        .filter((id) => id.length > 0),
    );
    this.invalidatePluginModelsCache();
    if (!this.isReady()) return { deferred: true };
    const result = await this.getClient().callOps(DshOpsAction.SyncProviders, payload);
    this.applySyncProvidersResult(result);
    return result;
  }

  async listCatalogModels(providerId: string): Promise<{ models: DiscoveredModel[] }> {
    const result = await this.getClient().callOps<{ models?: DiscoveredModel[] }>(
      DshOpsAction.ListCatalogModels,
      { providerId },
    );
    return { models: Array.isArray(result?.models) ? result.models : [] };
  }

  async resolveCatalogModels(params: {
    modelIds: string[];
    provider?: string;
    baseUrl?: string;
  }): Promise<Record<string, DiscoveredModel>> {
    if (params.modelIds.length === 0) return {};
    const result = await this.getClient().callOps<{ models?: Record<string, DiscoveredModel> }>(
      DshOpsAction.ResolveCatalogModels,
      params,
    );
    return result?.models && typeof result.models === 'object' ? result.models : {};
  }

  async testProviderConnection(
    request: ProviderConnectionTestRequest & { catalogProvider?: string },
  ): Promise<ProviderConnectionTestResult> {
    return this.getClient().callOps<ProviderConnectionTestResult>(
      DshOpsAction.TestProviderConnection,
      request,
    );
  }

  async syncMcpServers(
    servers: DshHostMcpServerSpec[],
    options?: { deferSseWait?: boolean; waitForServerName?: string },
  ): Promise<Record<string, unknown>> {
    this.lastMcpServers = servers;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncMcpServers, {
      servers,
      ...(options?.deferSseWait ? { deferSseWait: true } : {}),
      ...(options?.waitForServerName ? { waitForServerName: options.waitForServerName } : {}),
    });
  }

  async syncSkillsPolicy(policy: DshHostSkillsPolicy): Promise<Record<string, unknown>> {
    this.lastSkillsPolicy = policy;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncSkillsPolicy, policy);
  }

  async syncMemoryPolicy(policy: DshHostMemoryPolicy): Promise<Record<string, unknown>> {
    this.lastMemoryPolicy = policy;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncMemoryPolicy, policy);
  }

  async syncWebAccessPolicy(policy: DshHostWebAccessPolicy): Promise<Record<string, unknown>> {
    this.lastWebAccessPolicy = policy;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncWebAccessPolicy, policy);
  }

  async syncHostTools(tools: DshHostToolDescriptor[]): Promise<Record<string, unknown>> {
    this.lastHostTools = tools;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncHostTools, { tools });
  }

  async syncAgents(
    agents: DshHostAgentSpec[],
    workspaceDirectories?: string[],
    knownSessions?: DshWorkspaceSessionRef[],
    options?: { deferWorkspaceWarmup?: boolean },
  ): Promise<Record<string, unknown>> {
    const payload = {
      agents,
      workspaceDirectories,
      ...(knownSessions ? { knownSessions } : {}),
    };
    this.lastAgentSync = payload;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncAgents, {
      ...payload,
      ...(options?.deferWorkspaceWarmup ? { deferWorkspaceWarmup: true } : {}),
    });
  }

  async refreshAgentWorkspaces(
    workspaceDirectories?: string[],
    knownSessions?: DshWorkspaceSessionRef[],
  ): Promise<Record<string, unknown>> {
    if (!this.lastAgentSync) return { skipped: true };
    const payload = {
      agents: this.lastAgentSync.agents,
      workspaceDirectories: workspaceDirectories ?? this.lastAgentSync.workspaceDirectories,
      ...(knownSessions !== undefined
        ? { knownSessions }
        : this.lastAgentSync.knownSessions
          ? { knownSessions: this.lastAgentSync.knownSessions }
          : {}),
    };
    this.lastAgentSync = payload;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncAgents, payload);
  }

  async syncSubagentBindings(
    bindings: DshSubagentAgentBinding[],
    options: { replace?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    if (options.replace) {
      this.lastSubagentBindings.clear();
    }
    for (const binding of bindings) {
      if (binding.childSessionId && binding.targetAgentId) {
        this.lastSubagentBindings.set(binding.childSessionId, binding);
      }
    }
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncSubagentBindings, {
      bindings,
      replace: options.replace === true,
    });
  }

  async bindSessionContext(context: DshHostSessionContext): Promise<Record<string, unknown>> {
    if (context.unbind) {
      this.lastSessionPermissionPresets.delete(context.sessionId);
    } else if (context.permissionPresetExplicit && context.permissionPreset) {
      this.lastSessionPermissionPresets.set(context.sessionId, context.permissionPreset);
    }
    return this.getClient().callOps(DshOpsAction.BindSessionContext, context);
  }

  async deleteSessionFiles(sessionId: string): Promise<Record<string, unknown>> {
    this.lastSessionPermissionPresets.delete(sessionId);
    if (!this.isReady()) return { skipped: true };
    return this.getClient().callOps(DshOpsAction.DeleteSessionFiles, { sessionId });
  }

  async getRuntimeMemoryStats(): Promise<{
    pid: number | null;
    rssBytes?: number;
    heapUsedBytes?: number;
    heapTotalBytes?: number;
    externalBytes?: number;
    liveAgents?: number;
    liveSessions?: number;
    liveTerminals?: number;
    activeTurns?: number;
    reapedTotal?: number;
  } | null> {
    const pid = this.child?.pid ?? null;
    if (!this.isReady() && !this.hasLiveHost()) {
      return pid !== null ? { pid } : null;
    }
    try {
      const stats = await this.getClient().callOps<Record<string, unknown>>(
        DshOpsAction.MemoryStats,
        undefined,
        AbortSignal.timeout(3_000),
      );
      return {
        pid: typeof stats.pid === 'number' ? stats.pid : pid,
        ...(typeof stats.rssBytes === 'number' ? { rssBytes: stats.rssBytes } : {}),
        ...(typeof stats.heapUsedBytes === 'number' ? { heapUsedBytes: stats.heapUsedBytes } : {}),
        ...(typeof stats.heapTotalBytes === 'number' ? { heapTotalBytes: stats.heapTotalBytes } : {}),
        ...(typeof stats.externalBytes === 'number' ? { externalBytes: stats.externalBytes } : {}),
        ...(typeof stats.liveAgents === 'number' ? { liveAgents: stats.liveAgents } : {}),
        ...(typeof stats.liveSessions === 'number' ? { liveSessions: stats.liveSessions } : {}),
        ...(typeof stats.liveTerminals === 'number' ? { liveTerminals: stats.liveTerminals } : {}),
        ...(typeof stats.activeTurns === 'number' ? { activeTurns: stats.activeTurns } : {}),
        ...(typeof stats.reapedTotal === 'number' ? { reapedTotal: stats.reapedTotal } : {}),
      };
    } catch {
      return pid !== null ? { pid } : null;
    }
  }

  async setPermissionPreset(
    preset: DshPermissionPreset,
    sessionId?: string,
    checkAccess?: () => void,
    remoteOnly = false,
  ): Promise<Record<string, unknown>> {
    checkAccess?.();
    if (remoteOnly) {
      if (!sessionId || !checkAccess || !this.isReady()) throw new Error('Remote permission update unavailable');
      const receipt = await this.getClient().callOps(DshOpsAction.SetPermissionPreset,
        { preset, sessionId }, AbortSignal.timeout(5000), checkAccess);
      checkAccess();
      if (receipt.preset === preset && (receipt.configuredForNextActivation === sessionId
        || Array.isArray(receipt.appliedSessions) && receipt.appliedSessions.includes(sessionId))) {
        this.lastSessionPermissionPresets.set(sessionId, preset);
      }
      return receipt;
    }
    if (sessionId) {
      this.lastSessionPermissionPresets.set(sessionId, preset);
    } else {
      this.lastPermissionPreset = preset;
    }
    if (!this.isReady() && !this.hasLiveHost()) return { deferred: true, preset };
    return this.getClient().callOps(DshOpsAction.SetPermissionPreset, {
      preset,
      ...(sessionId ? { sessionId } : {}),
    }, AbortSignal.timeout(5000), checkAccess);
  }

  consumeApprovalCallContext(callId: string): DshApprovalCallContext | null {
    if (!callId) return null;
    const entry = this.approvalCallContexts.get(callId) ?? null;
    // Keep the bounded call context readable across multi-stage approvals for
    // the same tool invocation (e.g. tools/pre-execute guard followed by a
    // tool-internal sandbox escalation waterfall on the same callId).
    return entry ? structuredClone(entry) : null;
  }

  private recordApprovalCallContext(callId: string, context: DshApprovalCallContext): void {
    this.approvalCallContexts.set(callId, context);
    while (this.approvalCallContexts.size > 128) {
      const oldestKey = this.approvalCallContexts.keys().next().value;
      if (oldestKey === undefined) break;
      this.approvalCallContexts.delete(oldestKey);
    }
  }

  // ── Internal Boot & Supervision ────────────────────────────────────────────

  private prepareBundleCopies(refresh: boolean, sources?: ManagedBundleSources): void {
    const settings = this.cuaSettings;
    this.activeChannelsBundleDir = prepareManagedBundles(
      this.dshHomeDir, this.options.hostBundleDir, this.options.channelsBundleDir, refresh,
      settings ? original => cuaTrialPatch(
        original, settings.initialEnabled(), !!this.options.presentation,
      ) : undefined,
      sources,
    );
    this.channelsUnavailable = !!this.options.channelsBundleDir && !this.activeChannelsBundleDir;
  }

  private async doStart(
    options: DshRestartOptions = {},
    fallback?: DshProfileRecoveryState,
    retriedLink = false,
    retriedWorkspaceIndex = false,
  ): Promise<void> {
    const startRequestedAt = performance.now();
    const priorWorkspaceFailure = this.workspaceStorageFailureDetected;
    this.workspaceStorageFailureDetected = false;
    this.channelsUnavailable = false;
    this.lastError = null;
    this.startupErrorCode = undefined;
    this.profileRecovery = undefined;
    this.setPhase(DshHostPhase.Starting);
    let preparingProfile = false;
    let canRetryBase = false;

    try {
      const runtimeBinPath = path.join(this.options.runtimeDir, ...DSH_RUNTIME_ENTRY_RELPATH.split('/'));
      if (!fs.existsSync(runtimeBinPath)) {
        throw new Error(`DSH runtime binary not found at ${runtimeBinPath}`);
      }
      this.runtimeVersion = this.readRuntimeVersion();
      const pending = prefetchManagedBundles(
        this.options.hostBundleDir, this.options.channelsBundleDir, process.platform, this.options.runtimeDir,
      );
      const sources = pending && await pending;
      if (this.stopping) throw new DshHostStoppingError();
      this.prepareBundleCopies(!!options.repairProfile, sources);

      assertProfileDirectory(this.dshHomeDir);
      assertProfileDirectory(path.dirname(this.profileDir));
      fs.mkdirSync(this.dshHomeDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(this.workspacesDir, { recursive: true });
      preserveLegacyWorkspaceStorage(this.dshHomeDir, this.profileDir);
      const recovery = new DshProfileRecovery(this.profileDir, this.runtimeVersion);
      preparingProfile = !fallback;
      const manualBase = !fallback && await this.pluginRecovery.beforeBoot(options.restorePlugins);
      this.profileRecovery = fallback ?? (manualBase ? undefined : await recovery.prepare(
        options.repairProfile, () => this.stopping || this.pluginRecovery.switching,
      ));
      if (this.stopping) throw new DshHostStoppingError();
      const base = manualBase || isAutomaticBaseMode(this.profileRecovery);
      preparingProfile = !base;
      if (base && this.pluginRecovery.switching) throw new Error('Cannot verify a plugin update in base mode');
      this.launchProfile = base ? `lobsterai-base-${randomBytes(8).toString('hex')}` : DSH_PROFILE_NAME;
      if (base) {
        const parent = path.dirname(this.profileDir);
        fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
        if (!fs.lstatSync(parent).isDirectory()) throw new Error('Invalid DSH profiles directory');
        const dir = path.join(parent, this.launchProfile);
        fs.mkdirSync(dir, { mode: 0o700 });
        this.temporaryProfile = { dir, identity: fs.lstatSync(dir, { bigint: true }) };
      }
      const profile = this.ensureProfileIntegrity();
      // DSH resolves the package through the profile junction. If only that
      // lookup fails, the existing profile fallback creates a fresh junction.
      const profileBundle = path.join(path.dirname(profile.manifestPath), 'node_modules', DSH_HOST_BUNDLE_NAME);
      checkBundle(profileBundle, DSH_HOST_BUNDLE_NAME, this.activeHostBundleDir);
      if (this.activeChannelsBundleDir) {
        const channelLink = path.join(path.dirname(profile.manifestPath), 'node_modules', DSH_CHANNELS_BUNDLE_NAME);
        try {
          checkBundle(channelLink, DSH_CHANNELS_BUNDLE_NAME, this.activeChannelsBundleDir);
        } catch {
          this.channelsUnavailable = true;
          this.activeChannelsBundleDir = null;
          this.ensureProfileIntegrity();
        }
      }
      if (!base) {
        recovery.capture();
        canRetryBase = profile.preservedUserBundles.length > 0 || recovery.hasOverrides();
      }
      preparingProfile = false;

      await this.ensureBridgeServer();
      const childEnv = await withReadOnlyGitKeychain(this.buildChildEnv());
      if (this.stopping) throw new Error('DSH host stopped during startup');
      const launchInfo = this.prepareLaunchEntry(childEnv);

      this.cliShimPath = writeDshCliShim({
        binDir: path.join(this.dshHomeDir, 'bin'),
        electronPath: this.options.executablePath,
        runtimeEntryPath: launchInfo.entryPath,
        launcherPath: launchInfo.usesBundledPnpm ? launchInfo.entryPath : null,
        profileDir: this.profileDir,
        dshHomeDir: this.dshHomeDir,
      });

      if (this.drainPreviousHost) {
        await this.drainPreviousHost();
        this.drainPreviousHost = undefined;
      }
      const launchUrl = await this.spawnAndWaitForSafeLaunchUrl(launchInfo.entryPath, childEnv, startRequestedAt);
      const owner = this.child;
      const readyUrlAt = performance.now();

      const client = this.options.clientFactory
        ? this.options.clientFactory()
        : new DshTypertClient({
          runtimePid: owner?.pid,
          onSocketPressure: () => { void logSocketPressure(owner?.pid); },
        });
      this.client = client;
      client.on?.('disconnected', () => {
        if (this.client === client && this.disconnectedAt === null) this.setDisconnectedAt(Date.now());
      });
      client.on?.('connected', () => {
        if (this.client === client) this.setDisconnectedAt(null);
      });
      client.on?.('remote:plugin-manager/install-state', (progress: unknown) => {
        if (this.client !== client) return;
        if (
          progress
          && typeof progress === 'object'
          && typeof (progress as { requestId?: unknown }).requestId === 'string'
          && typeof (progress as { phase?: unknown }).phase === 'string'
        ) {
          this.emit('pluginInstallState', progress);
        }
      });
      client.on?.('remote:plugin-manager/install-log', (chunk: unknown) => {
        if (this.client !== client) return;
        if (
          chunk
          && typeof chunk === 'object'
          && typeof (chunk as { jobId?: unknown }).jobId === 'string'
          && typeof (chunk as { text?: unknown }).text === 'string'
        ) {
          this.emit('pluginInstallLog', chunk);
        }
      });
      client.on?.('remote:plugin-manager/update-state', (progress: unknown) => {
        if (this.client !== client) return;
        if (
          progress
          && typeof progress === 'object'
          && typeof (progress as { requestId?: unknown }).requestId === 'string'
          && typeof (progress as { step?: unknown }).step === 'string'
        ) {
          this.emit('pluginUpdateState', progress);
        }
      });
      client.on?.('remote:plugin-manager/changed', (change: unknown) => {
        if (this.client !== client) return;
        this.invalidatePluginModelsCache();
        this.emit('pluginsChanged', change && typeof change === 'object' ? change : {});
      });
      await client.connect(launchUrl);
      await checkHostHealth(client, this.activeHostBundleDir, profileBundle, this.bootDiagnostics);
      if (!this.isBaseProfile()) await this.cuaSettings?.bindAccount(client);
      if (this.activeChannelsBundleDir) this.channelsUnavailable = !await checkChannelsHealth(client);
      await this.pluginRecovery.verify(client);
      const healthyAt = performance.now();
      const startupTag = `[DshStartup] pid=${owner?.pid ?? 'unknown'}`;
      console.log(`${startupTag} stage=health-ok phaseMs=${Math.round(healthyAt - readyUrlAt)}`);

      this.authenticatedWebUrl = launchUrl;
      this.origin = new URL(launchUrl).origin;
      this.startedAt = Date.now();

      // Replay cached sync state (providers, skills, host tools, MCP, agents,
      // subagent bindings, permission preset) BEFORE transitioning to Ready so
      // callers waiting on host readiness never race against replay.
      await this.replayCachedSyncs(client);
      await this.pluginRecovery.commit(() => !this.stopping && this.child === owner && client.isConnected());
      if (this.stopping || this.child !== owner || !client.isConnected()) throw new Error('DSH host exited during startup');
      if (!base) recovery.commit();
      this.workspaceStorageFailureDetected = false;
      this.setDisconnectedAt(null);
      const readyAt = performance.now();
      console.log(`${startupTag} stage=host-ready phaseMs=${Math.round(readyAt - healthyAt)}`
        + ` totalMs=${Math.round(readyAt - startRequestedAt)}`);
      this.setPhase(DshHostPhase.Ready);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = message;
      if (isSocketBufferError(error)) {
        void logSocketPressure(this.child?.pid);
        this.startupErrorCode = OpenClawEngineErrorCode.NetworkResourcesUnavailable;
        this.lastError = SOCKET_BUFFER_ERROR;
      } else if (error instanceof DshStartupError) {
        this.startupErrorCode = error.errorCode;
      }
      await this.stopProcessOnly();
      const recovered = await this.pluginRecovery.recoverFailure().catch(() => {
        console.error('[DSH Host] Failed to verify the plugin restore point. Keeping recovery data');
        return false;
      });
      if (recovered && !this.stopping) {
        console.warn('[DSH Host] Reverted a failed staged plugin update before retrying startup');
        return this.doStart();
      }
      if (
        !this.stopping
        && !this.pluginRecovery.switching
        && !retriedWorkspaceIndex
        && error instanceof DshStartupError
        && error.errorCode === OpenClawEngineErrorCode.SessionServiceUnavailable
        && (this.workspaceStorageFailureDetected || (options.repairProfile && priorWorkspaceFailure))
      ) {
        const quarantined = backupAndQuarantineWorkspaceIndex(this.dshHomeDir, this.profileDir);
        if (quarantined.quarantined) {
          console.warn(`[DshStartup] Rebuilt inconsistent workspace index from sessions; backup=${quarantined.backupPath}`);
          return this.doStart(options, fallback, retriedLink, true);
        }
      }
      if (!fallback && !this.stopping && !this.pluginRecovery.switching) {
        if (error instanceof DshProfileLinkLostError && !retriedLink) {
          console.warn('[DSH Host] Host bundle link disappeared during startup, rebuilding it once');
          return this.doStart({}, undefined, true, retriedWorkspaceIndex);
        }
        // A base profile would link to the same managed bundle path.
        if (preparingProfile && this.startupErrorCode !== OpenClawEngineErrorCode.HostBundlePathMismatch) {
          console.warn('[DSH Host] Could not prepare the normal profile, using built-in bundles');
          return this.doStart({}, DshProfileRecoveryState.BaseBlocked, retriedLink, retriedWorkspaceIndex);
        }
        if (canRetryBase && error instanceof DshExtensionBootError) {
          console.warn('[DSH Host] Extension startup failed, retrying once with built-in bundles');
          return this.doStart({}, DshProfileRecoveryState.BasePlugin, retriedLink, retriedWorkspaceIndex);
        }
      }
      this.setPhase(DshHostPhase.Failed);
      this.emit('error', error instanceof Error ? error : new Error(message));
      throw error;
    }
  }

  /**
   * Re-verifies `workspaceRegistry` / `sessionController` availability when a
   * runtime RPC fails with `active Service "sessionController" is unavailable`.
   * Transitions the host to `Failed` (`SessionServiceUnavailable`) if degraded.
   */
  async verifySessionServicesHealth(): Promise<boolean> {
    const client = this.client;
    if (this.phase !== DshHostPhase.Ready || !client?.isConnected()) return false;
    try {
      const health = await client.callOps<{ ok?: boolean; sessionServicesReady?: boolean }>(
        DshOpsAction.Health, {}, AbortSignal.timeout(4_000),
      );
      if (health?.ok === true && health.sessionServicesReady === true) return true;
      if (health?.ok === true && health.sessionServicesReady === false) {
        this.startupErrorCode = OpenClawEngineErrorCode.SessionServiceUnavailable;
        this.lastError = 'workspaceRegistry / sessionController';
        this.setPhase(DshHostPhase.Failed);
        return false;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async replayCachedSyncs(clientArg?: DshTypertClient): Promise<void> {
    const client = clientArg ?? this.client;
    if (!client || !client.isConnected()) return;
    const owner = this.child;
    const retry = createConfigRetry(() => !this.stopping && this.child === owner
      && this.client === client && client.isConnected() ? client : null);
    // Only repeat the failed configuration write, never a turn or an earlier
    // successful setting. Non-transport errors must still fail startup.
    const replay = async (action: DshOpsAction, payload: unknown): Promise<Record<string, unknown>> => {
      for (;;) {
        try {
          return await client.callOps(action, payload);
        } catch (error) {
          if (!isConfigConnectionReset(error) || !await retry()) throw error;
          console.warn(`[DSH Host] Retrying cached configuration after a connection reset (${action})`);
        }
      }
    };
    if (this.lastProvidersPayload) {
      const result = await replay(DshOpsAction.SyncProviders, this.lastProvidersPayload);
      this.applySyncProvidersResult(result);
    }
    if (this.lastSkillsPolicy) {
      await replay(DshOpsAction.SyncSkillsPolicy, this.lastSkillsPolicy);
    }
    if (this.lastMemoryPolicy) {
      await replay(DshOpsAction.SyncMemoryPolicy, this.lastMemoryPolicy);
    }
    if (this.lastWebAccessPolicy) {
      await replay(DshOpsAction.SyncWebAccessPolicy, this.lastWebAccessPolicy);
    }
    if (this.lastHostTools) {
      await replay(DshOpsAction.SyncHostTools, { tools: this.lastHostTools });
    }
    if (this.lastMcpServers) {
      const mcpResult = await replay(DshOpsAction.SyncMcpServers, {
        servers: this.lastMcpServers,
        deferSseWait: true,
      });
      if (mcpResult && typeof mcpResult === 'object') {
        if (mcpResult.available === false) {
          console.warn('[DshHostManager] replay syncMcpServers reported mcpManager unavailable');
        }
        const errors = Array.isArray(mcpResult.errors) ? mcpResult.errors : [];
        if (errors.length > 0) {
          console.warn(`[DshHostManager] replay syncMcpServers reported ${errors.length} error(s): ${errors.join('; ')}`);
        }
      }
    }
    if (this.lastAgentSync) {
      await replay(DshOpsAction.SyncAgents, {
        ...this.lastAgentSync,
        deferWorkspaceWarmup: true,
      });
    }
    if (this.lastSubagentBindings.size > 0) {
      await replay(DshOpsAction.SyncSubagentBindings, {
        bindings: [...this.lastSubagentBindings.values()],
        replace: true,
      });
    }
    const preset = this.lastPermissionPreset;
    const verifyPermissions = this.isBaseProfile() || !!this.profileRecovery;
    const applied = await replay(DshOpsAction.SetPermissionPreset, { preset });
    if (verifyPermissions && applied?.defaultPermissionPreset !== preset) throw new Error('DSH default permission replay failed');
    for (const [sessionId, sessionPreset] of this.lastSessionPermissionPresets.entries()) {
      const result = await replay(DshOpsAction.SetPermissionPreset, {
        preset: sessionPreset,
        sessionId,
      });
      if (verifyPermissions && result?.preset !== sessionPreset) throw new Error('DSH session permission replay failed');
    }
  }

  private readRuntimeVersion(): string | null {
    try {
      const pkgPath = path.join(this.options.runtimeDir, 'package.json');
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
      return typeof parsed.version === 'string' ? parsed.version : null;
    } catch {
      return null;
    }
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    const additions = this.options.resolveChildEnvAdditions?.();
    const resolvedRuntimeEnv = this.options.resolveRuntimeEnv?.();
    return buildIsolatedDshChildEnv({
      baseEnv: this.options.baseEnv ?? process.env,
      dshHomeDir: this.dshHomeDir,
      bridgeUrl: this.bridgeUrl,
      bridgeSecret: this.bridgeSecret,
      hostIpcSocketPath: this.hostIpcSocketPath,
      workspacesDir: this.workspacesDir,
      skillsDir: this.options.skillsDir,
      emailAccountsPath: path.join(this.emailConfigDir, 'accounts.json'),
      emailEnvPath: path.join(this.emailConfigDir, '.env'),
      searchPolicy: this.options.searchPolicy ?? DshSearchPolicy.AllowAll,
      runtimeDir: this.options.runtimeDir,
      runtimeVersion: this.runtimeVersion,
      executablePath: this.options.executablePath,
      timeZone: additions?.timeZone ?? this.options.timeZone,
      nodeShimDir: additions?.nodeShimDir ?? this.options.nodeShimDir ?? this.options.nodeToolchain?.nodeShimDir,
      npmBinDir: additions?.npmBinDir ?? this.options.npmBinDir ?? this.options.nodeToolchain?.npmBinDir,
      prependPathDirs: [
        ...(additions?.prependPathDirs ?? []),
        ...(this.options.prependPathDirs ?? []),
        ...(resolvedRuntimeEnv?.prependPathDirs ?? []),
      ],
      appendPathDirs: additions?.appendPathDirs,
      extraPathDirs: [
        ...(this.options.extraPathDirs ?? []),
        ...(resolvedRuntimeEnv?.extraPathDirs ?? []),
      ],
      extraEnv: {
        ...(this.options.extraEnv ?? {}),
        ...(resolvedRuntimeEnv?.extraEnv ?? {}),
        ...(additions?.extraEnv ?? {}),
      },
      instanceId: this.options.instanceId,
      skipElectronRunAsNode: this.options.skipElectronRunAsNode,
    });
  }

  private prepareLaunchEntry(childEnv: NodeJS.ProcessEnv): { entryPath: string; usesBundledPnpm: boolean } {
    let toolchain: DshNodeToolchain | null = null;
    try {
      toolchain = this.options.nodeToolchainSource?.() ?? this.options.nodeToolchain ?? null;
    } catch (error) {
      console.warn('[DSH Host] Could not resolve Node toolchain for bundled pnpm; continuing without shims', error);
    }
    const prepared = prepareDshLaunchEntry({
      runtimeDir: this.options.runtimeDir,
      dshHomeDir: this.dshHomeDir,
      electronPath: this.options.executablePath,
      toolchain,
      baseEnv: childEnv,
    });
    if (!prepared.usesBundledPnpm) {
      console.warn(`[DSH Host] Runtime at ${this.options.runtimeDir} bundles no pnpm; falling back to direct runtime entry`);
    }
    return prepared;
  }

  private async terminateChildForRetry(child: SupervisedProcess): Promise<void> {
    if (this.child === child) this.child = null;
    if (child.closed || child.exitCode !== null || child.signalCode != null) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(escalate);
        clearTimeout(deadline);
        resolve();
      };
      const escalate = setTimeout(() => {
        if (child.exitCode === null && child.signalCode == null) child.kill('SIGKILL');
      }, 2_000);
      const deadline = setTimeout(() => {
        child.off('exit', done);
        resolve();
      }, 5_000);
      child.once('exit', done);
      child.kill('SIGTERM');
    });
  }

  private async spawnAndWaitForSafeLaunchUrl(
    launchEntryPath: string,
    childEnv: NodeJS.ProcessEnv,
    startRequestedAt: number,
  ): Promise<string> {
    let requestedPort = 0;
    for (let attempt = 0; attempt <= MAX_SAFE_DSH_PORT_RETRIES; attempt += 1) {
      const launchUrl = await this.spawnAndWaitForLaunchUrl(
        launchEntryPath,
        childEnv,
        startRequestedAt,
        requestedPort,
      );
      if (isSafeDshLaunchUrl(launchUrl)) {
        return launchUrl;
      }
      console.warn(
        `[DSH Host] launch URL used restricted HTTP port (${new URL(launchUrl).port || 'unknown'}); restarting on a safe port (attempt ${attempt + 1}/${MAX_SAFE_DSH_PORT_RETRIES})`,
      );
      const badChild = this.child;
      if (badChild) {
        await this.terminateChildForRetry(badChild);
      }
      if (this.stopping) {
        throw new DshHostStoppingError();
      }
      if (attempt === MAX_SAFE_DSH_PORT_RETRIES) {
        throw new Error(`DSH host repeatedly bound a restricted HTTP port (${new URL(launchUrl).port})`);
      }
      requestedPort = await probeSafeLoopbackPort('127.0.0.1');
    }
    throw new Error('DSH host failed to acquire a safe launch port');
  }

  private spawnAndWaitForLaunchUrl(
    launchEntryPath: string,
    childEnv: NodeJS.ProcessEnv,
    startRequestedAt: number,
    port = 0,
  ): Promise<string> {
    fs.mkdirSync(this.dshHomeDir, { recursive: true, mode: 0o700 });
    const win32CursorGuard = ensureWin32AppStartingGuardScript(this.dshHomeDir);
    const args = [
      ...DSH_NODE_EXEC_ARGV,
      ...(win32CursorGuard ? ['--require', win32CursorGuard] : []),
      launchEntryPath,
      '--profile',
      this.launchProfile,
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ];
    if (this.child && !this.child.closed) throw new Error('Previous DSH host is still terminating');
    const requestedAt = performance.now();
    const child = new SupervisedProcess({
      executable: this.options.executablePath, args,
      options: { cwd: this.dshHomeDir, env: childEnv, windowsHide: true },
    });
    this.child = child;
    const bootTimeoutMs = this.options.bootTimeoutMs ?? resolveDefaultDshBootTimeoutMs();
    const layout = path.normalize(this.options.runtimeDir).split(path.sep).includes('app.asar') ? 'asar' : 'directory';

    return new Promise<string>((resolve, reject) => {
      let stderrBuf = '';
      const diagnostics = new ExtensionBootDiagnostics();
      this.bootDiagnostics = diagnostics;
      let settled = false;

      const timeout = (budget: number): void => {
        if (settled) return;
        settled = true;
        reject(new DshHostBootTimeoutError(budget, stderrBuf));
      };
      let timer = setTimeout(timeout, PROCESS_START_TIMEOUT_MS, PROCESS_START_TIMEOUT_MS);
      let spawnStartedAt: number | undefined;
      let launchUrl: string | undefined;
      const startupTag = (): string => `[DshStartup] pid=${child.pid ?? 'unknown'}`;
      // Worker stdout and the spawn acknowledgement use different channels.
      // Bind the client only after we know the PID belonging to this URL.
      const ready = (): void => {
        if (settled || spawnStartedAt === undefined || !launchUrl) return;
        settled = true;
        clearTimeout(timer);
        const spawnToUrlMs = Math.round(performance.now() - spawnStartedAt);
        console.log(`[DSH Host] ready URL received in ${spawnToUrlMs}ms ${startupTag()} stage=ready-url spawnToUrlMs=${spawnToUrlMs}`);
        resolve(launchUrl);
        launchUrl = undefined;
      };
      child.once('spawn', (createMs: number) => {
        if (
          typeof child.pid === 'number'
          && !child.closed
          && child.exitCode === null
          && child.signalCode == null
          && typeof writeDshHostPidRecord === 'function'
        ) {
          writeDshHostPidRecord(this.hostPidFilePath, child.pid, this.options.executablePath);
        }
        if (settled) return;
        clearTimeout(timer);
        spawnStartedAt = performance.now();
        timer = setTimeout(timeout, bootTimeoutMs, bootTimeoutMs);
        console.log(`${startupTag()} stage=spawn prepareMs=${Math.round(requestedAt - startRequestedAt)}`
          + ` runtime=${this.runtimeVersion ?? 'unknown'} layout=${layout} target=${process.platform}-${process.arch}`
          + ` createMs=${Math.round(createMs)} launchMs=${Math.round(spawnStartedAt - requestedAt)}`);
        ready();
      });

      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
        // Keep the launch credential for the handshake only.
        this.emit('log', { stream: 'stdout', text: line.replace(/([?&]token=)[^&#\s]+/gi, '$1[redacted]') });
        if (!settled && !launchUrl) {
          launchUrl = LAUNCH_URL_PATTERN.exec(line)?.[1];
          ready();
        }
      });

      createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (text) => {
        this.emit('log', { stream: 'stderr', text });
        if (this.child === child && isWorkspaceRegistryStorageFailure(text)) {
          this.workspaceStorageFailureDetected = true;
        }
        // stdout can deliver the launch URL before stderr reports plugin import failures.
        if (!settled || (this.child === child && this.phase === DshHostPhase.Starting)) diagnostics.observe(text);
        if (!settled) stderrBuf = (stderrBuf + text + '\n').slice(-2000);
      });

      child.once('error', (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      });

      child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        this.options.presentation?.close(child.pid);
        if (typeof child.pid === 'number' && typeof clearDshHostPidRecord === 'function') {
          clearDshHostPidRecord(this.hostPidFilePath, child.pid);
        }
        if (this.child !== child) return;
        this.child = null;
        this.releaseTemporaryProfile();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (diagnostics.socketBufferFailure) {
            reject(new DshStartupError(OpenClawEngineErrorCode.NetworkResourcesUnavailable, SOCKET_BUFFER_ERROR));
            return;
          }
          const Failure = code === 1 && !signal && diagnostics.canFallback ? DshExtensionBootError : Error;
          reject(new Failure(`DSH host exited before ready (code=${String(code)}, signal=${String(signal)}).\nSTDERR:\n${stderrBuf.slice(-2000)}`));
          return;
        }
        if (!this.stopping && this.terminatingChild !== child && this.phase === DshHostPhase.Ready) {
          this.handleUnexpectedExit(code, signal);
        }
      });
    });
  }

  private handleUnexpectedExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.setDisconnectedAt(this.disconnectedAt ?? Date.now());
    const reason = `DSH host exited unexpectedly (code=${String(code)}, signal=${String(signal)})`;
    this.lastError = reason;
    this.authenticatedWebUrl = null;
    this.origin = null;
    const oldClient = this.client;
    this.client = null;
    void oldClient?.close().catch((): void => undefined);

    const maxRestarts = this.options.maxAutoRestarts ?? DEFAULT_MAX_AUTO_RESTARTS;
    if (this.restartCount >= maxRestarts) {
      this.setPhase(DshHostPhase.Failed);
      this.emit('error', new Error(`${reason}; exceeded max auto-restarts (${maxRestarts})`));
      return;
    }

    this.restartCount += 1;
    this.setPhase(DshHostPhase.Restarting);
    const delayMs = Math.min(8_000, 1_000 * this.restartCount);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      this.start().catch(() => {
        // Error already recorded & emitted in doStart().
      });
    }, delayMs);
  }

  private releaseTemporaryProfile(): void {
    if (!this.temporaryProfile) return;
    const { dir, identity } = this.temporaryProfile;
    this.temporaryProfile = undefined;
    try {
      assertProfileDirectory(this.dshHomeDir);
      assertProfileDirectory(path.dirname(dir));
      const current = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
      if (!current?.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino) return;
      if (isDisposableBaseProfile(dir)) removeTreeNoFollowSync(dir);
    } catch {
      console.warn('[DSH Host] Could not remove the temporary base profile');
    }
  }

  private async stopProcessOnly(exitTimeoutMs = 10_000): Promise<void> {
    const child = this.child;
    this.terminatingChild = child;
    const client = this.client;
    this.client = null;
    this.authenticatedWebUrl = null;
    this.origin = null;
    if (client) {
      await client.close().catch((): void => undefined);
    }

    if (!child || child.closed) {
      this.releaseTemporaryProfile();
      this.terminatingChild = null;
      return;
    }
    const requestedAt = performance.now();
    this.childExitDeadline = requestedAt + exitTimeoutMs;
    // A close notice can precede the supervisor's exit. The next service
    // cannot start until the previous worker has actually released its slot.
    const running = () => child.exitCode === null && child.signalCode == null;
    await new Promise<void>((resolve, reject) => {
      const exited = () => {
        clearTimeout(escalate);
        clearTimeout(deadline);
        console.log(`[DSH Host] Child exit confirmed in ${Math.round(performance.now() - requestedAt)}ms`);
        resolve();
      };
      const escalate = setTimeout(() => {
        if (running()) child.kill('SIGKILL');
      }, 5_000);
      const deadline = setTimeout(() => {
        child.off('exit', exited);
        console.warn('[DshHostManager] Service exit unconfirmed', {
          pid: child.pid, exitTimeoutMs, exitCode: child.exitCode, signal: child.signalCode,
        });
        reject(new Error('Could not confirm the previous DSH host exited'));
      }, exitTimeoutMs);
      child.once('exit', exited);
      if (running()) child.kill('SIGTERM');
    }).finally(() => {
      this.childExitDeadline = 0;
      this.terminatingChild = null;
    });
  }

  // ── Authenticated Local Callback Bridge ────────────────────────────────────

  private async ensureBridgeServer(): Promise<void> {
    if (this.hostIpcSocketPath && this.bridgeUrl) return;
    if (this.options.hostIpcServer) {
      this.options.hostIpcServer.registerRoute(
        DshHostIpcRoutePrefix.DshBridge,
        (req, res) => this.handleBridgeRequest(req, res),
      );
      const endpoint = await this.options.hostIpcServer.start();
      this.hostIpcSocketPath = endpoint.socketPath;
      this.bridgeSecret = endpoint.secret;
      this.bridgeUrl = endpoint.origin;
      return;
    }
    const owned = new LobsterHostIpcServer({ secret: this.bridgeSecret });
    owned.registerRoute(
      DshHostIpcRoutePrefix.DshBridge,
      (req, res) => this.handleBridgeRequest(req, res),
    );
    const endpoint = await owned.start();
    this.ownedHostIpcServer = owned;
    this.hostIpcSocketPath = endpoint.socketPath;
    this.bridgeSecret = endpoint.secret;
    this.bridgeUrl = endpoint.origin;
  }

  private async stopBridgeServer(): Promise<void> {
    this.hostIpcSocketPath = '';
    this.bridgeUrl = '';
    if (this.options.hostIpcServer) {
      this.options.hostIpcServer.unregisterRoute(DshHostIpcRoutePrefix.DshBridge);
    }
    const owned = this.ownedHostIpcServer;
    this.ownedHostIpcServer = null;
    if (owned) {
      await owned.stop();
    }
  }

  private isAuthorizedBridgeRequest(req: http.IncomingMessage): boolean {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return false;
    const actual = Buffer.from(auth.slice(7), 'utf8');
    const expected = Buffer.from(this.bridgeSecret, 'utf8');
    return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
  }

  private async handleBridgeRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }
    if (!this.isAuthorizedBridgeRequest(req)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    let body: Record<string, unknown>;
    try {
      const raw = await readRequestBody(req, MAX_BRIDGE_BODY_BYTES);
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid JSON body' }));
      return;
    }

    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    try {
      if (pathname === DSH_BRIDGE_CUA_PATH && this.options.presentation) {
        const result = await this.options.presentation.control(this.child?.pid, body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
      if (typeof body.remoteRequestId === 'string' && (pathname === '/dsh-bridge/tool-execute'
        || pathname === '/dsh-bridge/approval-evaluate'
        || pathname === DSH_BRIDGE_DELIVERY_WITNESS_PATH)) {
        if (!this.remoteToolGuard || !body.coworkSessionId || !body.agentId) throw new Error('Remote tool authorization unavailable');
        this.remoteToolGuard(String(body.coworkSessionId), body.remoteRequestId, String(body.agentId), typeof body.sessionId === 'string' ? body.sessionId : undefined);
      }
      if (pathname === '/dsh-bridge/tool-cancel') {
        const invocation = body.invocation;
        if (typeof invocation !== 'string' || !invocation || invocation.length > 64) throw new Error('Invalid invocation');
        const active = this.bridgeCalls.get(invocation);
        if (active) active.abort();
        else {
          // Cancellation can beat a large request body on another connection.
          this.cancelledCalls.add(invocation);
          setTimeout(() => this.cancelledCalls.delete(invocation), 60_000).unref();
        }
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (pathname === '/dsh-bridge/tool-execute') {
        if (typeof body?.toolName !== 'string' || !body.toolName.trim()) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Expected a non-empty tool name' }));
          return;
        }
        const request: DshBridgeToolExecuteRequest = {
          remoteRequestId: typeof body.remoteRequestId === 'string' ? body.remoteRequestId : undefined,
          toolName: body.toolName,
          args: (body.args && typeof body.args === 'object' ? body.args : {}) as Record<string, unknown>,
          callId: typeof body.callId === 'string' ? body.callId : undefined,
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          agentId: typeof body.agentId === 'string' && body.agentId ? body.agentId : 'main',
          coworkSessionId: typeof body.coworkSessionId === 'string' ? body.coworkSessionId : undefined,
          workspaceDir: typeof body.workspaceDir === 'string' && body.workspaceDir.trim().length > 0
            ? body.workspaceDir.trim()
            : undefined,
        };
        const tool = this.bridgeTools.get(request.toolName) ?? this.fallbackBridgeTool;
        if (!tool) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `No host tool handler registered for "${request.toolName}"` }));
          return;
        }
        const controller = new AbortController();
        const invocation = typeof body.invocation === 'string' ? body.invocation : undefined;
        if (invocation) {
          if (this.cancelledCalls.delete(invocation) || this.bridgeCalls.has(invocation)) throw new Error('Inactive invocation');
          this.bridgeCalls.set(invocation, controller);
        }
        const onDisconnect = () => controller.abort();
        res.once('close', onDisconnect);
        // A desktop approval or a media render can outlast fetch's five-minute
        // header and body deadlines. Whitespace keeps the JSON response open.
        res.setHeader('content-type', 'application/json');
        const keepalive = setInterval(() => {
          if (!res.destroyed) res.write(' ');
        }, BRIDGE_KEEPALIVE_MS);
        keepalive.unref();
        try {
          if (res.destroyed) return;
          const data = await tool.execute({ ...request, signal: controller.signal });
          if (!res.destroyed) {
            res.end(JSON.stringify(data ?? { ok: true }));
          }
        } finally {
          clearInterval(keepalive);
          if (invocation) this.bridgeCalls.delete(invocation);
          res.off('close', onDisconnect);
        }
        return;
      }

      if (pathname === '/dsh-bridge/approval-evaluate') {
        const callId = typeof body.callId === 'string' ? body.callId : undefined;
        const toolName = String(body.toolName ?? '');
        const rawPreset = typeof body.permissionPreset === 'string' ? body.permissionPreset : undefined;
        const permissionPreset =
          rawPreset === DshPermissionPreset.ReadOnly
          || rawPreset === DshPermissionPreset.WorkspaceWrite
          || rawPreset === DshPermissionPreset.FullAccess
            ? rawPreset
            : undefined;
        // Children inherit the boundary from the original registered root.
        let policySession = typeof body.sessionId === 'string' ? body.sessionId : undefined;
        for (let depth = 0; policySession && depth < 4; depth++) {
          const parent = this.lastSubagentBindings.get(policySession)?.parentDshSessionId;
          if (!parent) break;
          policySession = parent;
        }
        const desired = policySession ? this.lastSessionPermissionPresets.get(policySession) : undefined;
        if (desired && desired !== permissionPreset) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ kind: 'deny', reason: 'Session permission update is pending.' }));
          return;
        }
        if (callId) {
          this.recordApprovalCallContext(callId, {
            ...(body.requiresPluginApproval === true ? { requiresPluginApproval: true } : {}),
            pwshArgumentsAttested: body.pwshArgumentsAttested === true,
            bashArgumentsAttested: body.bashArgumentsAttested === true,
            fsArgumentsAttested: body.fsArgumentsAttested === true,
            workspaceDeletion: parseWorkspaceDeletion(body.workspaceDeletion),
            effectiveWorkdir: typeof body.effectiveWorkdir === 'string' ? body.effectiveWorkdir : undefined,
            nativeSessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
            coworkSessionId: typeof body.coworkSessionId === 'string' ? body.coworkSessionId : undefined,
            toolName,
            args: (body.args && typeof body.args === 'object' && !Array.isArray(body.args)
              ? body.args
              : {}) as Record<string, unknown>,
            permissionPreset,
            recordedAt: Date.now(),
          });
        }
        if (!this.approvalEvaluator) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ kind: 'passthrough' }));
          return;
        }
        const decision = await this.approvalEvaluator({
          ...(body.requiresPluginApproval === true ? { requiresPluginApproval: true } : {}),
          pwshArgumentsAttested: body.pwshArgumentsAttested === true,
          remoteRequestId: typeof body.remoteRequestId === 'string' ? body.remoteRequestId : undefined,
          toolName,
          args: body.args,
          callId,
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          agentId: typeof body.agentId === 'string' && body.agentId ? body.agentId : 'main',
          coworkSessionId: typeof body.coworkSessionId === 'string' ? body.coworkSessionId : undefined,
          effectiveWorkdir: typeof body.effectiveWorkdir === 'string' ? body.effectiveWorkdir : undefined,
          executionMode: typeof body.executionMode === 'string' ? body.executionMode : undefined,
          permissionPreset,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(decision));
        return;
      }

      if (pathname === '/dsh-bridge/channel-event') {
        const result = this.channelEventHandler ? await this.channelEventHandler(body) : { ok: true };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result ?? { ok: true }));
        return;
      }

      if (pathname === DSH_BRIDGE_SUBAGENT_BINDING_PATH) {
        const action = body.action === 'delete' ? 'delete' : 'set';
        const childSessionId = typeof body.childSessionId === 'string' ? body.childSessionId.trim() : '';
        if (!childSessionId) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'childSessionId is required' }));
          return;
        }
        if (action === 'delete') {
          this.lastSubagentBindings.delete(childSessionId);
          await this.subagentBindingHandler?.({ action: 'delete', childSessionId });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        const parentDshSessionId = typeof body.parentDshSessionId === 'string' ? body.parentDshSessionId.trim() : '';
        const rootCoworkSessionId = typeof body.rootCoworkSessionId === 'string' ? body.rootCoworkSessionId.trim() : '';
        const targetAgentId = typeof body.targetAgentId === 'string' ? body.targetAgentId.trim() : '';
        if (!parentDshSessionId || !rootCoworkSessionId || !targetAgentId) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'parentDshSessionId, rootCoworkSessionId, and targetAgentId are required' }));
          return;
        }
        const remoteRequestId = typeof body.remoteRequestId === 'string' && body.remoteRequestId || undefined;
        if (remoteRequestId && !this.subagentBindingHandler) throw new Error('Remote delegation guard unavailable');
        const binding: DshSubagentAgentBinding = {
          remoteRequestId,
          childSessionId,
          parentDshSessionId,
          rootCoworkSessionId,
          targetAgentId,
          createdAt: Date.now(),
        };
        await this.subagentBindingHandler?.({ action: 'set', ...binding });
        this.lastSubagentBindings.set(childSessionId, binding);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === DSH_BRIDGE_DELIVERY_WITNESS_PATH) {
        if (!this.deliveryWitnessHandler) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, skipped: true }));
          return;
        }
        const rawPaths = Array.isArray(body.paths) ? body.paths : [];
        const paths: DshBridgeDeliveryWitnessPathEntry[] = [];
        for (const item of rawPaths.slice(0, 16)) {
          if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).filePath === 'string') {
            paths.push({
              filePath: String((item as Record<string, unknown>).filePath),
              existedBefore: (item as Record<string, unknown>).existedBefore === true,
            });
          }
        }
        const result = await this.deliveryWitnessHandler({
          remoteRequestId: typeof body.remoteRequestId === 'string' ? body.remoteRequestId : undefined,
          coworkSessionId: typeof body.coworkSessionId === 'string' ? body.coworkSessionId : undefined,
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          agentId: typeof body.agentId === 'string' && body.agentId ? body.agentId : 'main',
          callId: typeof body.callId === 'string' ? body.callId : undefined,
          toolName: typeof body.toolName === 'string' ? body.toolName : '',
          paths,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result ?? { ok: true }));
        return;
      }

      if (pathname === DSH_BRIDGE_WEB_SEARCH_PATH) {
        const query = typeof body.query === 'string' ? body.query.trim() : '';
        if (!query) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'query is required' }));
          return;
        }
        if (!this.webSearchHandler) {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'LobsterAI in-app web search handler is not registered' }));
          return;
        }
        const maxResults = typeof body.maxResults === 'number' && Number.isFinite(body.maxResults)
          ? Math.floor(body.maxResults)
          : undefined;
        const controller = new AbortController();
        const onDisconnect = () => controller.abort();
        res.once('close', onDisconnect);
        res.setHeader('content-type', 'application/json');
        const keepalive = setInterval(() => {
          if (!res.destroyed) res.write(' ');
        }, BRIDGE_KEEPALIVE_MS);
        keepalive.unref();
        try {
          if (res.destroyed) return;
          const result = await this.webSearchHandler({
            query,
            ...(maxResults !== undefined ? { maxResults } : {}),
            signal: controller.signal,
          });
          if (!res.destroyed) {
            res.end(JSON.stringify(result));
          }
        } finally {
          clearInterval(keepalive);
          res.off('close', onDisconnect);
        }
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Unknown bridge route: ${pathname}` }));
    } catch (error) {
      if (res.destroyed) return;
      console.warn('[DshHostManager] Bridge request failed:', error);
      const message = error instanceof Error ? error.message : 'Bridge request failed';
      if (res.headersSent) {
        res.end(JSON.stringify({ bridgeError: message }));
      } else {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: message }));
      }
    }
  }

  private setPhase(next: DshHostPhase): void {
    if (this.phase === next) return;
    this.phase = next;
    this.emit('phaseChange', next, this.getStatus());
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new Error('Bridge request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
