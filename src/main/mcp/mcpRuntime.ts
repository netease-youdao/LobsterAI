import crypto from 'crypto';
import { app, BrowserWindow } from 'electron';
import path from 'path';

import { COMPUTER_USE_MCP_TOOL_CALL_TIMEOUT_MS } from '../../shared/computerUse/constants';
import { CoworkIpcChannel } from '../../shared/cowork/constants';
import { ASK_USER_QUESTION_TOOL_NAME, SESSION_AGNOSTIC_PERMISSION_SESSION_ID } from '../../shared/cowork/constants';
import { McpAuthMode } from '../../shared/mcp/auth';
import { McpIpcChannel, McpManagedConnection } from '../../shared/mcp/constants';
import type { McpToolDiscoveryRequest } from '../../shared/mcp/toolDiscovery';
import type { MediaConfirmationResponse } from '../../shared/media/confirmation';
import {
  ConfirmationBehavior,
  MediaConfirmationAction,
  type MediaConfirmationCommand,
  MediaConfirmationGrant,
  MediaConfirmationKind,
  MediaConfirmationReason,
  VideoReferenceKind,
} from '../../shared/media/confirmation';
import { NeteaseMail } from '../../shared/neteaseMail/constants';
import { getNeteaseMailNativeTools, getNeteaseMailScopes } from '../../shared/neteaseMail/scopes';
import {
  isComputerUseKitInstalled,
  isComputerUseSkillEnabled,
  syncComputerUseSkillFromRuntime,
} from '../computerUse/computerUseKit';
import { resolveComputerUseMcpServer } from '../computerUse/computerUseMcpServer';
import { installComputerUseRuntime } from '../computerUse/computerUseRuntime';
import { t } from '../i18n';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { ensureElectronNodeShim, getElectronNodeRuntimePath } from '../libs/coworkUtil';
import {
  type AgentSettingsToolHandler,
  type AskUserOptions,
  type AskUserRequest,
  type AskUserResponse,
  AskUserResponseReason,
  type BrowserToolRequest,
  type BrowserToolResponse,
  type DecisionToolHandler,
  type EditorToolHandler,
  McpBridgeServer,
  type MediaGenerationRequest,
  type MediaGenerationResponse,
} from '../libs/mcpBridgeServer';
import { applyNodeSystemCaDefault } from '../libs/nodeSystemCaEnv';
import { resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey } from '../libs/openclawLocalSessionResolver';
import { applyPythonEncodingDefaults } from '../libs/pythonEncodingEnv';
import { appendPythonRuntimeToEnv } from '../libs/pythonRuntime';
import { resolveStdioCommand } from '../libs/resolveStdioCommand';
import type { SqliteStore } from '../sqliteStore';
import { PKULAW_RESOURCE } from './marketplaceOAuth';
import { createMcpLaunchSourceFingerprint, McpLaunchResolutionStatus } from './mcpLaunchResolution';
import { McpLaunchResolverManager } from './mcpLaunchResolverManager';
import type { McpOAuthTokenRecord } from './mcpOAuthManager';
import { type McpServerRecord, McpStore } from './mcpStore';
import type { McpToolDiscoveryLaunch } from './mcpToolDiscovery';
import { getNeteaseMailOAuthConfig, matchesNeteaseMailRegistration } from './neteaseMailConfig';
import type { ResolvedMcpServer } from './types';

export type { AskUserResponse, MediaGenerationRequest, MediaGenerationResponse };

// Covers the host's bounded connection wait and the surrounding config sync.
const MANAGED_MCP_SYNC_TIMEOUT_MS = 18_000;

function remoteMcpHeaders(url: string | undefined, headers?: Record<string, string>) {
  if (url === 'https://mcp.parallel.ai/mcp?tools=web_search') {
    if (Object.keys(headers ?? {}).some(name => name.toLowerCase() === 'user-agent')) return headers;
    return { ...headers, 'User-Agent': `LobsterAI/${app.getVersion()}` };
  }
  // PKULaw attributes MCP traffic to the client_name used in dynamic registration.
  if (url !== PKULAW_RESOURCE && url !== PKULAW_RESOURCE + '/') return headers;
  const result = { ...headers };
  for (const name of Object.keys(result)) {
    if (name.toLowerCase() === 'user-agent') {
      delete result[name];
    }
  }
  result['User-Agent'] = 'LobsterAI';
  return result;
}

interface ManagedLaunchConnection {
  sourceFingerprint: string;
  serverUpdatedAt: number;
  pending: Promise<void> | null;
}

const getPackagedNpmBinDir = (): string => (app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin')
  : '');

/** Runtime env omitted by the MCP inheritance allowlist; server overrides win. */
function buildMcpShimEnv(...overrides: (Record<string, string> | undefined)[]): Record<string, string> {
  let shimEnv: Record<string, string> = {
    LOBSTERAI_ELECTRON_PATH: getElectronNodeRuntimePath(),
  };
  const npmBinDir = getPackagedNpmBinDir();
  if (npmBinDir) {
    shimEnv.LOBSTERAI_NPM_BIN_DIR = npmBinDir;
  }
  for (const override of overrides) {
    shimEnv = { ...shimEnv, ...override };
  }
  applyPythonEncodingDefaults(shimEnv, { sources: [process.env, ...overrides] });
  applyNodeSystemCaDefault(shimEnv);
  return shimEnv;
}

/**
 * PATH as the gateway passes it to its MCP children (see startGateway in
 * openclawEngineManager): node/npx shims and the Windows Python runtime first.
 */
function buildGatewayChildPath(): string {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH || process.env.Path || '',
  };
  appendPythonRuntimeToEnv(env);
  const npmBinDir = getPackagedNpmBinDir() || path.join(app.getAppPath(), 'node_modules', 'npm', 'bin');
  const nodeShimDir = ensureElectronNodeShim(getElectronNodeRuntimePath(), npmBinDir);
  return [nodeShimDir, env.PATH].filter(Boolean).join(path.delimiter);
}

const REMOTE_MEDIA_QUESTION_IDS: Record<MediaConfirmationKind, string> = {
  [MediaConfirmationKind.Image]: 'media_confirm_image',
  [MediaConfirmationKind.Video]: 'media_confirm_video',
};
const REMOTE_QUESTION_TEXT_MAX_BYTES = 4000;
const REMOTE_QUESTION_HEADER_MAX_BYTES = 80;
const REMOTE_QUESTION_TITLE_MAX_BYTES = 512;
const REMOTE_OPTION_LABEL_MAX_BYTES = 512;
const REMOTE_OPTION_DESC_MAX_BYTES = 2000;
const utf8Encoder = new TextEncoder();

function utf8Bytes(value: string): number {
  return utf8Encoder.encode(value).length;
}

function clampUtf8(value: string, maxBytes: number): string {
  if (utf8Bytes(value) <= maxBytes) return value;
  const suffix = '…';
  const suffixBytes = utf8Bytes(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);
  let bytes = 0;
  let result = '';
  for (const ch of value) {
    const chBytes = utf8Bytes(ch);
    if (bytes + chBytes > budget) break;
    result += ch;
    bytes += chBytes;
  }
  return result + (budget > 0 && result.length < value.length ? suffix : '');
}

interface PendingRemoteQuestion {
  request: AskUserRequest;
  remoteRequestId: string;
  remoteAllowed: boolean;
  terminal?: AskUserResponse;
  media?: {
    revision: number;
    itemQuestionId: string;
    acceptLabel: string;
    turnLabel?: string;
    origQuestion: string;
    origAcceptLabel: string;
  };
}

function buildRemoteMediaConfirmationForm(request: AskUserRequest): {
  title: string;
  item: {
    questionId: string;
    header: string;
    question: string;
    options: Array<{ label: string; description?: string }>;
    multiSelect: boolean;
    isOther: boolean;
    allowSkip: boolean;
  };
  acceptLabel: string;
  turnLabel?: string;
  origQuestion: string;
  origAcceptLabel: string;
} | null {
  const state = request.mediaConfirmation;
  const source = request.questions[0];
  if (!state || !source || request.questions.length !== 1 || !source.options[0]?.label) return null;

  const itemQuestionId = REMOTE_MEDIA_QUESTION_IDS[state.kind];
  const fallbackTitle = state.kind === MediaConfirmationKind.Image
    ? t('mediaExtraImageConfirmTitle')
    : t('mediaVideoConfirmTitle');
  const title = clampUtf8((source.title || source.header || fallbackTitle).trim() || fallbackTitle, REMOTE_QUESTION_TITLE_MAX_BYTES);
  const header = state.repriced ? clampUtf8(t('mediaVideoConfirmRepriced').trim(), REMOTE_QUESTION_HEADER_MAX_BYTES) : '';

  const origAcceptLabel = source.options[0].label;
  const acceptLabel = clampUtf8(origAcceptLabel.trim() || t('mediaVideoConfirmAccept'), REMOTE_OPTION_LABEL_MAX_BYTES);
  const rawAcceptDesc = source.options[0].description?.trim();
  const options: Array<{ label: string; description?: string }> = [{
    label: acceptLabel,
    ...(rawAcceptDesc ? { description: clampUtf8(rawAcceptDesc, REMOTE_OPTION_DESC_MAX_BYTES) } : {}),
  }];

  let turnLabel: string | undefined;
  if (state.turnGrant === true) {
    const candidate = clampUtf8(t('mediaImageConfirmTurn').trim(), REMOTE_OPTION_LABEL_MAX_BYTES);
    if (candidate && candidate !== acceptLabel) {
      const hint = t('mediaImageConfirmTurnHint').trim();
      options.push({
        label: candidate,
        ...(hint ? { description: clampUtf8(hint, REMOTE_OPTION_DESC_MAX_BYTES) } : {}),
      });
      turnLabel = candidate;
    }
  }

  let body: string;
  if (state.kind === MediaConfirmationKind.Video && source.video) {
    const video = source.video;
    const modelLabel = t('mediaVideoConfirmModel');
    const sep = /^[\x20-\x7E]+$/.test(modelLabel) ? ': ' : '：';
    const costLine = source.subtitle?.trim()
      || (video.estimatedCredits !== undefined
        ? t('mediaVideoConfirmCostEstimate', { credits: video.estimatedCredits })
        : [t('mediaVideoConfirmCostUnknown'), video.pricingNote?.trim()].filter(Boolean).join('\n'));
    const specs: string[] = [`${modelLabel}${sep}${video.model}`];
    if (video.resolution) specs.push(`${t('mediaVideoConfirmResolution')}${sep}${video.resolution}`);
    if (video.durationSeconds !== undefined) {
      specs.push(`${t('mediaVideoConfirmDuration')}${sep}${t('mediaVideoConfirmDurationValue', { seconds: video.durationSeconds })}`);
    }
    if (video.aspectRatio) specs.push(`${t('mediaVideoConfirmAspectRatio')}${sep}${video.aspectRatio}`);
    if (video.audio) specs.push(t('mediaVideoConfirmAudio'));
    if (video.references.length > 0) {
      const imageCount = video.references.filter(ref => ref.kind === VideoReferenceKind.Image).length;
      const videoCount = video.references.filter(ref => ref.kind === VideoReferenceKind.Video).length;
      const refParts: string[] = [];
      if (imageCount > 0) refParts.push(`${imageCount} × ${t('mediaVideoConfirmReferenceImage')}`);
      if (videoCount > 0) refParts.push(`${videoCount} × ${t('mediaVideoConfirmReferenceVideo')}`);
      if (refParts.length > 0) specs.push(`${t('mediaVideoConfirmReferences')}${sep}${refParts.join(' · ')}`);
    }
    const prefixSections = [costLine, specs.join('\n')].filter(Boolean);
    const prefix = prefixSections.join('\n\n');
    const promptHeader = `${t('mediaVideoConfirmPrompt')}${sep}`;
    const trimmedPrompt = video.prompt.trim();
    if (trimmedPrompt) {
      const separator = prefix ? '\n\n' : '';
      const fixedBytes = utf8Bytes(prefix + separator + promptHeader);
      const remaining = REMOTE_QUESTION_TEXT_MAX_BYTES - fixedBytes;
      body = remaining > 16
        ? `${prefix}${separator}${promptHeader}${clampUtf8(trimmedPrompt, remaining)}`
        : clampUtf8(prefix || source.question, REMOTE_QUESTION_TEXT_MAX_BYTES);
    } else {
      body = clampUtf8(prefix || source.question, REMOTE_QUESTION_TEXT_MAX_BYTES);
    }
  } else {
    const sections = [source.question.trim(), source.subtitle?.trim()].filter(Boolean);
    body = clampUtf8(sections.join('\n\n') || title, REMOTE_QUESTION_TEXT_MAX_BYTES);
  }

  return {
    title,
    item: {
      questionId: itemQuestionId,
      header,
      question: body,
      options,
      multiSelect: false,
      isOther: false,
      allowSkip: false,
    },
    acceptLabel,
    turnLabel,
    origQuestion: source.question,
    origAcceptLabel,
  };
}

function questionStatus(response: AskUserResponse): 'answered' | 'cancelled' | 'expired' | 'unavailable' {
  if (
    response.reason === AskUserResponseReason.Timeout
    || response.reason === MediaConfirmationReason.Timeout
    || response.reason === MediaConfirmationReason.NotDisplayed
    || response.reason === MediaConfirmationReason.Expired
  ) return 'expired';
  if (
    response.reason === AskUserResponseReason.Unavailable
    || response.reason === MediaConfirmationReason.NoRoute
    || response.reason === MediaConfirmationReason.AccountChanged
    || response.reason === MediaConfirmationReason.Interrupted
  ) return 'unavailable';
  return response.behavior === 'allow' ? 'answered' : 'cancelled';
}

function questionAnswers(request: AskUserRequest, response: AskUserResponse): Record<string, string[]> {
  return Object.fromEntries(request.questions.map((question, index) => {
    const value = response.answers?.[question.question];
    return [`q_${index}`, typeof value !== 'string' || !value ? []
      : question.multiSelect ? value.split('|||').map(item => item.trim()).filter(Boolean) : [value]];
  }));
}

export interface McpRuntimeDeps {
  permissionSessions?: Map<string, string>;
  captureAccountSnapshot?: () => () => boolean;
  getMailToken?: (serverId: string) => McpOAuthTokenRecord | null;
  getStore: () => SqliteStore;
  syncOpenClawConfig: (options: {
    reason: string;
    restartGatewayIfRunning?: boolean;
    expectedImpact?: string;
    waitForMcpServerId?: string;
  }) => Promise<{ success: boolean; changed: boolean; mcpServerConnected?: boolean }>;
  /** Fired when an AskUserQuestion request is surfaced to the renderer. */
  onAskUserRequested?: (sessionId: string, request: { requestId: string; toolName: string }) => void;
  /** Fired when a pending AskUserQuestion request is dismissed upstream. */
  onAskUserDismissed?: (requestId: string) => void;
  registerQuestion?: NonNullable<CoworkRuntime['registerQuestion']>;
  settleQuestion?: NonNullable<CoworkRuntime['settleQuestion']>;
  /** Persisted bridge secret; openclaw.json must stay stable across launches. */
  bridgeSecret?: string;
  /** Callback-server port from the previous launch. */
  getBridgePreferredPort?: () => number | undefined;
  onBridgePortBound?: (port: number) => void;
}

export class McpRuntime {
  private agentSettingsToolHandler: AgentSettingsToolHandler | null = null;
  setAgentSettingsToolHandler(handler: AgentSettingsToolHandler): void {
    this.agentSettingsToolHandler = handler;
    this.bridgeServer?.onAgentSettingsTool(handler);
  }
  getAgentSettingsCallbackUrl(): string | null { return this.bridgeServer?.agentSettingsCallbackUrl ?? null; }

  private mcpStore: McpStore | null = null;
  private launchResolverManager: McpLaunchResolverManager | null = null;
  private readonly launchConnections = new Map<string, ManagedLaunchConnection>();
  private bridgeServer: McpBridgeServer | null = null;
  private readonly bridgeSecret: string;
  private readonly remoteQuestions = new Map<string, PendingRemoteQuestion>();
  private readonly localQuestionAccess = new Map<string, {
    sessionId: string;
    expiresAt: number;
    isCurrentAccount: () => boolean;
  }>();
  private resolvedServersCache: ResolvedMcpServer[] = [];
  private mediaGenerationHandler:
    | ((request: MediaGenerationRequest) => Promise<MediaGenerationResponse>)
    | null = null;
  private browserToolHandler:
    | ((request: BrowserToolRequest) => Promise<BrowserToolResponse>)
    | null = null;
  private decisionToolHandler: DecisionToolHandler | null = null;
  private readonly editorToolHandlers = new Map<string, { editorName: string; handler: EditorToolHandler }>();

  constructor(private readonly deps: McpRuntimeDeps) {
    this.bridgeSecret = deps.bridgeSecret || crypto.randomUUID();
  }

  getStore(): McpStore {
    if (!this.mcpStore) {
      const sqliteStore = this.deps.getStore();
      this.mcpStore = new McpStore(sqliteStore.getDatabase());
    }
    return this.mcpStore;
  }

  getLaunchResolverManager(): McpLaunchResolverManager {
    if (!this.launchResolverManager) {
      this.launchResolverManager = new McpLaunchResolverManager(
        this.getStore(),
        () => this.broadcastServersChanged(),
        (reason, readyServerId) => this.syncLaunchConnection(reason, readyServerId),
      );
    }
    return this.launchResolverManager;
  }

  ensureLaunchResolution(serverId: string, reason: string): void {
    this.getLaunchResolverManager().ensureResolved(serverId, reason);
  }

  private getLaunchConnection(server: McpServerRecord): ManagedLaunchConnection | undefined {
    const connection = this.launchConnections.get(server.id);
    if (
      !server.enabled
      || connection?.serverUpdatedAt !== server.updatedAt
      || connection.sourceFingerprint !== server.launchResolution?.sourceFingerprint
    ) return undefined;
    return connection;
  }

  getDisplayServers(): Array<McpServerRecord & { runtimeConnection?: McpManagedConnection }> {
    return this.getStore().listServers().map(server => {
      const connection = this.getLaunchConnection(server);
      return connection ? {
        ...server,
        runtimeConnection: connection.pending ? McpManagedConnection.Connecting : McpManagedConnection.Connected,
      } : server;
    });
  }

  private syncLaunchConnection(reason: string, serverId?: string): void {
    const server = serverId ? this.getStore().getServer(serverId) : null;
    const resolution = server?.enabled ? this.getLaunchResolverManager().getReadyResolution(server) : undefined;
    const waitForMcpServerId = resolution && server ? server.id : undefined;
    const sync = Promise.resolve().then(() => this.deps.syncOpenClawConfig({
      reason,
      expectedImpact: 'sync',
      ...(waitForMcpServerId ? { waitForMcpServerId } : {}),
    })).catch((err): null => {
      console.error('[MCP] config sync error after launch resolution:', err);
      return null;
    });
    if (!server || !resolution) return;

    const connection: ManagedLaunchConnection = {
      sourceFingerprint: resolution.sourceFingerprint,
      serverUpdatedAt: server.updatedAt,
      pending: null,
    };
    const timeout = AbortSignal.timeout(MANAGED_MCP_SYNC_TIMEOUT_MS);
    connection.pending = new Promise<void>(resolve => {
      const finish = (connected: boolean) => {
        timeout.removeEventListener('abort', onTimeout);
        if (this.launchConnections.get(server.id) === connection) {
          if (connected) connection.pending = null;
          else this.launchConnections.delete(server.id);
          this.broadcastServersChanged();
        }
        resolve();
      };
      const onTimeout = () => finish(false);
      timeout.addEventListener('abort', onTimeout, { once: true });
      void sync.then(result => finish(result?.success === true && result.mcpServerConnected === true));
    });
    this.launchConnections.set(server.id, connection);
  }

  async waitForPendingLaunchConnections(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const pending: Promise<void>[] = [];
    for (const [id, connection] of this.launchConnections) {
      if (!connection.pending) continue;
      const server = this.getStore().getServer(id);
      if (server && this.getLaunchConnection(server) === connection) pending.push(connection.pending);
    }
    if (pending.length === 0) return;

    await new Promise<void>(resolve => {
      const finish = () => {
        signal.removeEventListener('abort', finish);
        resolve();
      };
      signal.addEventListener('abort', finish, { once: true });
      void Promise.all(pending).then(finish, finish);
    });
  }

  setMediaGenerationHandler(
    handler: (request: MediaGenerationRequest) => Promise<MediaGenerationResponse>,
  ): void {
    this.mediaGenerationHandler = handler;
  }

  async executeMediaGeneration(request: MediaGenerationRequest): Promise<MediaGenerationResponse> {
    if (!this.mediaGenerationHandler) {
      return {
        content: [{ type: 'text', text: 'Media generation service is not ready yet.' }],
        isError: true,
      };
    }
    return await this.mediaGenerationHandler(request);
  }

  setBrowserToolHandler(
    handler: (request: BrowserToolRequest) => Promise<BrowserToolResponse>,
  ): void {
    this.browserToolHandler = handler;
    this.bridgeServer?.onBrowserTool(handler);
  }

  setDecisionToolHandler(handler: DecisionToolHandler): void {
    this.decisionToolHandler = handler;
  }

  /** Serve a document editor's agent tools on the bridge at `/<route>/tool`. */
  setEditorToolHandler(route: string, editorName: string, handler: EditorToolHandler): void {
    this.editorToolHandlers.set(route, { editorName, handler });
    this.bridgeServer?.onEditorTool(route, editorName, handler);
  }

  getEditorCallbackUrl(route: string): string | null {
    return this.bridgeServer?.editorCallbackUrl(route) ?? null;
  }

  getAskUserCallbackUrl(): string | null {
    return this.bridgeServer?.askUserCallbackUrl ?? null;
  }

  getMediaCallbackUrl(): string | null {
    return this.bridgeServer?.mediaCallbackUrl ?? null;
  }

  getBrowserCallbackUrl(): string | null {
    return this.bridgeServer?.browserCallbackUrl ?? null;
  }

  getDecisionCallbackUrl(): string | null {
    return this.bridgeServer?.decisionCallbackUrl ?? null;
  }

  getHostInfoUrl(): string | null {
    return this.bridgeServer?.hostInfoUrl ?? null;
  }

  getBridgeSecret(): string {
    return this.bridgeSecret;
  }

  getResolvedServersCache(): ResolvedMcpServer[] {
    return this.resolvedServersCache;
  }

  async refreshResolvedServersCache(): Promise<ResolvedMcpServer[]> {
    this.resolvedServersCache = await this.getResolvedServers();
    return this.resolvedServersCache;
  }

  clearResolvedServersCache(): void {
    this.resolvedServersCache = [];
  }

  async startAskUserServer(): Promise<void> {
    if (this.bridgeServer?.port) return;

    if (!this.bridgeServer) {
      this.bridgeServer = new McpBridgeServer(this.bridgeSecret);
    }
    console.log('[AskUser] starting HTTP callback server...');
    const port = await this.bridgeServer.start(this.deps.getBridgePreferredPort?.());
    this.deps.onBridgePortBound?.(port);

    this.bridgeServer.onAskUser(request => {
      const sessionId = request.sessionKey
        ? resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey(
            this.deps.getStore().getDatabase(),
            request.sessionKey,
          )
        : SESSION_AGNOSTIC_PERMISSION_SESSION_ID;
      if (!sessionId) {
        console.warn('[AskUser] denied request for non-desktop or unknown session:', request.sessionKey);
        this.resolveAskUser(request.requestId, { behavior: 'deny' });
        return;
      }
      this.deps.permissionSessions?.set(request.requestId, sessionId);
      try {
        const isCurrentAccount = this.deps.captureAccountSnapshot?.();
        if (!isCurrentAccount || !isCurrentAccount()) {
          console.warn('[AskUser] Request account is unavailable', { requestId: request.requestId });
          this.resolveAskUser(request.requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
          return;
        }
        this.localQuestionAccess.set(request.requestId, { sessionId, expiresAt: request.expiresAt, isCurrentAccount });
      } catch (error) {
        console.error('[AskUser] Failed to capture request account', { requestId: request.requestId }, error);
        this.resolveAskUser(request.requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
        return;
      }
      console.debug('[AskUser] Registered desktop question', {
        requestId: request.requestId, sessionId, localOnly: request.localOnly === true, expiresAt: request.expiresAt,
      });
      const registeredRemotely = this.registerQuestion(sessionId, request);
      const windows = BrowserWindow.getAllWindows();
      let delivered = false;
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send(CoworkIpcChannel.StreamPermission, {
            sessionId,
            request: {
              requestId: request.requestId,
              toolName: ASK_USER_QUESTION_TOOL_NAME,
              toolInput: {
                questions: request.questions,
                ...(request.mediaConfirmation ? { mediaConfirmation: request.mediaConfirmation } : {}),
                ...(request.sessionKey ? { sessionKey: request.sessionKey } : {}),
              },
            },
          });
          delivered = true;
        } catch (error) {
          console.error('[AskUser] failed to send permission request to window:', error);
        }
      });
      if (request.mediaConfirmation && !delivered && !registeredRemotely) {
        this.resolveAskUser(request.requestId, { behavior: 'deny', reason: MediaConfirmationReason.NoRoute });
        return;
      }
      if (!request.mediaConfirmation || request.mediaConfirmation.sequence === 1) this.deps.onAskUserRequested?.(sessionId, {
        requestId: request.requestId,
        toolName: ASK_USER_QUESTION_TOOL_NAME,
      });
    });

    this.bridgeServer.onAskUserSettled((requestId, response) => {
      const pending = this.remoteQuestions.get(requestId);
      if (!pending) return;
      pending.terminal = response;
      this.remoteQuestions.delete(requestId);
      const status = questionStatus(response);
      const answers = response.behavior === 'allow'
        ? (pending.media
          ? {
              [pending.media.itemQuestionId]: [
                response.grant === MediaConfirmationGrant.Turn && pending.media.turnLabel
                  ? pending.media.turnLabel
                  : pending.media.acceptLabel,
              ],
            }
          : questionAnswers(pending.request, response))
        : undefined;
      this.deps.settleQuestion?.(pending.remoteRequestId, {
        status,
        ...(answers ? { answers } : {}),
      });
    });

    this.bridgeServer.onAskUserDismiss(requestId => {
      this.localQuestionAccess.delete(requestId);
      this.deps.permissionSessions?.delete(requestId);
      const orphaned = this.remoteQuestions.get(requestId);
      if (orphaned) {
        this.remoteQuestions.delete(requestId);
        try {
          this.deps.settleQuestion?.(orphaned.remoteRequestId, { status: 'unavailable' });
        } catch {
          // ignore
        }
      }
      console.debug('[AskUser] Dismissed desktop question', { requestId });
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send(CoworkIpcChannel.StreamPermissionDismiss, { requestId });
        } catch {
          // ignore
        }
      });
      this.deps.onAskUserDismissed?.(requestId);
    });

    this.bridgeServer.onMediaGeneration(request => this.executeMediaGeneration(request));

    if (this.agentSettingsToolHandler) this.bridgeServer.onAgentSettingsTool(this.agentSettingsToolHandler);
    this.bridgeServer.onDecisionTool(async (request, signal) => {
      if (!this.decisionToolHandler) {
        return {
          content: [{ type: 'text', text: 'The decision model service is not ready yet.' }],
          isError: true,
        };
      }
      return await this.decisionToolHandler(request, signal);
    });

    if (this.browserToolHandler) {
      this.bridgeServer.onBrowserTool(this.browserToolHandler);
    }
    for (const [route, { editorName, handler }] of this.editorToolHandlers) {
      this.bridgeServer.onEditorTool(route, editorName, handler);
    }
  }

  /** Only a verified desktop session may publish a legacy or media confirmation form to remote control. */
  private registerQuestion(sessionId: string, request: AskUserRequest): boolean {
    if (request.localOnly || !this.deps.registerQuestion || !request.sessionKey
      || sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID) return false;
    if (request.mediaConfirmation) {
      return this.registerMediaConfirmationQuestion(sessionId, request);
    }
    try {
      // Do not discard a secret marker while adapting the ordinary form contract.
      if (request.questions.some(question => {
        const raw = question as unknown as Record<string, unknown>;
        return raw.isSecret === true || raw.secretStore !== undefined;
      })) return false;
      // Legacy answers use the question text as their key; duplicate keys cannot round-trip.
      if (new Set(request.questions.map(question => question.question)).size !== request.questions.length) return false;
      const snapshot: AskUserRequest = { ...request, questions: request.questions.map(question => ({
        ...question, options: question.options.map(option => ({ ...option })),
      })) };
      const pending: PendingRemoteQuestion = { request: snapshot, remoteRequestId: request.requestId, remoteAllowed: false };
      this.remoteQuestions.set(request.requestId, pending);
      const registered = this.deps.registerQuestion({
        requestId: request.requestId, sessionId, kind: 'legacy',
        createdAt: request.createdAt, expiresAt: request.expiresAt,
        questions: snapshot.questions.map((question, index) => ({
          questionId: `q_${index}`, header: question.header ?? '', question: question.question,
          options: question.options, multiSelect: question.multiSelect === true,
          isOther: question.isOther ?? true, allowSkip: question.allowSkip ?? true,
        })),
        resolve: response => {
          if (!this.canAccessLocalQuestion(request.requestId)) {
            const applied = this.resolveAskUser(request.requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
            return { kind: 'known_not_applied', reason: 'QUESTION_UNAVAILABLE',
              ...(applied && pending.terminal ? { status: questionStatus(pending.terminal) } : {}) };
          }
          const answers: Record<string, string> = Object.create(null);
          const skippedQuestionIds: string[] = [];
          if (response.action === 'answer') snapshot.questions.forEach((question, index) => {
            const values = response.answers[`q_${index}`] ?? [];
            if (values.length) answers[question.question] = question.multiSelect ? values.join('|||') : values[0];
            else skippedQuestionIds.push(question.id ?? `question-${index + 1}`);
          });
          const applied = this.resolveAskUser(request.requestId, response.action === 'answer'
            ? { behavior: 'allow', answers, ...(skippedQuestionIds.length ? { skippedQuestionIds } : {}) }
            : { behavior: 'deny' });
          if (!applied || !pending.terminal) return { kind: 'known_not_applied', reason: 'QUESTION_UNAVAILABLE' };
          if (pending.terminal.reason) return { kind: 'known_not_applied', status: questionStatus(pending.terminal), reason: 'QUESTION_UNAVAILABLE' };
          return { kind: 'confirmed', status: questionStatus(pending.terminal),
            ...(pending.terminal.behavior === 'allow' ? { answers: questionAnswers(snapshot, pending.terminal) } : {}) };
        },
      });
      if (!registered) {
        if (this.remoteQuestions.get(request.requestId) === pending) this.remoteQuestions.delete(request.requestId);
        return false;
      }
      pending.remoteAllowed = registered.remoteAllowed;
      return registered.remoteAllowed;
    } catch (error) {
      this.remoteQuestions.delete(request.requestId);
      console.warn('[AskUser] remote question registration unavailable; local form remains usable', error instanceof Error ? error.name : 'Error');
      return false;
    }
  }

  /**
   * Publishes a recoverable paid-media confirmation to remote control under a
   * revision-scoped question ID so repricing supersedes the old form cleanly
   * without mutating an immutable remote question binding.
   */
  private registerMediaConfirmationQuestion(sessionId: string, request: AskUserRequest): boolean {
    const state = request.mediaConfirmation;
    if (!state || !this.deps.registerQuestion) return false;
    const existing = this.remoteQuestions.get(request.requestId);
    if (existing?.media?.revision === state.revision) return existing.remoteAllowed;
    if (existing?.media) {
      this.remoteQuestions.delete(request.requestId);
      try {
        this.deps.settleQuestion?.(existing.remoteRequestId, { status: 'unavailable' });
      } catch {
        // ignore
      }
    }
    try {
      const form = buildRemoteMediaConfirmationForm(request);
      if (!form) return false;
      const revision = state.revision;
      const remoteRequestId = `${request.requestId}:rev:${revision}`;
      const snapshot: AskUserRequest = {
        ...request,
        questions: request.questions.map(question => ({
          ...question,
          options: question.options.map(option => ({ ...option })),
        })),
      };
      const pending: PendingRemoteQuestion = {
        request: snapshot,
        remoteRequestId,
        remoteAllowed: false,
        media: {
          revision,
          itemQuestionId: form.item.questionId,
          acceptLabel: form.acceptLabel,
          turnLabel: form.turnLabel,
          origQuestion: form.origQuestion,
          origAcceptLabel: form.origAcceptLabel,
        },
      };
      this.remoteQuestions.set(request.requestId, pending);
      const registered = this.deps.registerQuestion({
        requestId: remoteRequestId,
        sessionId,
        kind: 'legacy',
        title: form.title,
        createdAt: request.createdAt,
        expiresAt: state.retainedUntil,
        questions: [form.item],
        resolve: async response => {
          if (!this.canAccessLocalQuestion(request.requestId)) {
            this.resolveAskUser(request.requestId, { behavior: 'deny', reason: MediaConfirmationReason.AccountChanged });
            return {
              kind: 'known_not_applied',
              reason: 'QUESTION_UNAVAILABLE',
              ...(pending.terminal ? { status: questionStatus(pending.terminal) } : {}),
            };
          }
          if (response.action === 'cancel') {
            const applied = await this.actOnMediaConfirmation({
              requestId: request.requestId,
              revision,
              action: MediaConfirmationAction.Respond,
              response: { behavior: ConfirmationBehavior.Deny },
            });
            if (pending.terminal) {
              const status = questionStatus(pending.terminal);
              if (applied && status === 'cancelled') return { kind: 'confirmed', status };
              return { kind: 'known_not_applied', status, reason: 'QUESTION_UNAVAILABLE' };
            }
            return { kind: 'known_not_applied', reason: 'QUESTION_STALE' };
          }

          const selected = response.answers[form.item.questionId] ?? [];
          const choice = selected.length === 1 ? selected[0] : undefined;
          const grant = choice && form.turnLabel && choice === form.turnLabel
            ? MediaConfirmationGrant.Turn
            : choice === form.acceptLabel
              ? MediaConfirmationGrant.Once
              : undefined;
          if (!grant || !choice) {
            return { kind: 'known_not_applied', reason: 'QUESTION_INVALID_ANSWER' };
          }

          // Mark the confirmation visible if desktop never focused the card so mobile approval is accepted.
          const shown = await this.actOnMediaConfirmation({
            requestId: request.requestId,
            revision,
            action: MediaConfirmationAction.Shown,
          });
          if (!shown) {
            if (pending.terminal) {
              return { kind: 'known_not_applied', status: questionStatus(pending.terminal), reason: 'QUESTION_UNAVAILABLE' };
            }
            return { kind: 'known_not_applied', reason: 'QUESTION_STALE' };
          }

          const applied = await this.actOnMediaConfirmation({
            requestId: request.requestId,
            revision,
            action: MediaConfirmationAction.Respond,
            response: {
              behavior: ConfirmationBehavior.Allow,
              answers: { [form.origQuestion]: form.origAcceptLabel },
              ...(grant === MediaConfirmationGrant.Turn ? { grant: MediaConfirmationGrant.Turn } : {}),
            },
          });

          if (pending.terminal) {
            const status = questionStatus(pending.terminal);
            if (applied && pending.terminal.behavior === ConfirmationBehavior.Allow && status === 'answered') {
              return { kind: 'confirmed', status, answers: { [form.item.questionId]: [choice] } };
            }
            return { kind: 'known_not_applied', status, reason: 'QUESTION_UNAVAILABLE' };
          }

          // Repriced to revision + 1 (new remote question already registered) or transient refresh failure.
          if (applied) {
            return { kind: 'known_not_applied', status: 'unavailable', reason: 'QUESTION_STALE' };
          }
          const stillPendingSameRevision = (this.bridgeServer?.getPendingMediaConfirmations() ?? [])
            .some(item => item.requestId === request.requestId && item.mediaConfirmation?.revision === revision);
          return stillPendingSameRevision
            ? { kind: 'known_not_applied', reason: 'QUESTION_NOT_DISPATCHED' }
            : { kind: 'known_not_applied', status: 'unavailable', reason: 'QUESTION_STALE' };
        },
      });
      if (!registered) {
        if (this.remoteQuestions.get(request.requestId) === pending) this.remoteQuestions.delete(request.requestId);
        return false;
      }
      pending.remoteAllowed = registered.remoteAllowed;
      return registered.remoteAllowed;
    } catch (error) {
      if (this.remoteQuestions.get(request.requestId)?.media?.revision === state.revision) {
        this.remoteQuestions.delete(request.requestId);
      }
      console.warn('[AskUser] remote media confirmation registration unavailable; local card remains usable', error instanceof Error ? error.name : 'Error');
      return false;
    }
  }

  canAccessLocalQuestion(requestId: string): boolean {
    const access = this.localQuestionAccess.get(requestId);
    return !!access && this.deps.permissionSessions?.get(requestId) === access.sessionId
      && Date.now() < access.expiresAt && access.isCurrentAccount();
  }

  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs: number,
    options: AskUserOptions & { recoverableMedia: NonNullable<AskUserOptions['recoverableMedia']> },
  ): Promise<MediaConfirmationResponse | null>;
  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs?: number,
    options?: AskUserOptions,
  ): Promise<AskUserResponse | null>;
  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs?: number,
    options?: AskUserOptions,
  ): Promise<AskUserResponse | null> {
    if (!this.bridgeServer) return null;
    return await this.bridgeServer.askUserInternal(questions, timeoutMs, options);
  }

  getPendingMediaConfirmations() {
    return (this.bridgeServer?.getPendingMediaConfirmations() ?? []).flatMap(request => {
      const sessionId = request.sessionKey ? resolveLocalDesktopCoworkSessionIdByOpenClawSessionKey(
        this.deps.getStore().getDatabase(), request.sessionKey,
      ) : null;
      if (!sessionId) { this.bridgeServer?.resolveAskUser(request.requestId, { behavior: 'deny' }); return []; }
      return [{ sessionId, requestId: request.requestId, toolName: ASK_USER_QUESTION_TOOL_NAME,
        toolInput: { questions: request.questions, mediaConfirmation: request.mediaConfirmation } }];
    });
  }

  actOnMediaConfirmation(command: MediaConfirmationCommand): Promise<boolean> {
    return this.bridgeServer?.actOnMediaConfirmation(command) ?? Promise.resolve(false);
  }

  resolveAskUser(requestId: string, response: AskUserResponse): boolean {
    return this.bridgeServer?.resolveAskUser(requestId, response) ?? false;
  }

  broadcastServersChanged(): void {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(McpIpcChannel.Changed);
      } catch {
        // ignore destroyed windows
      }
    });
  }

  /**
   * Launch settings for listing a server's tools from the settings form. Uses
   * the same resolution as getResolvedServers() so the names match what
   * OpenClaw loads: a ready managed npx install is reused while the launch
   * fields are unchanged; otherwise the raw command runs (npx may download).
   */
  async resolveToolDiscoveryLaunch(request: McpToolDiscoveryRequest): Promise<McpToolDiscoveryLaunch> {
    if (request.transportType !== 'stdio') {
      return {
        name: request.name,
        transportType: request.transportType,
        url: request.url,
        headers: remoteMcpHeaders(request.url, request.headers),
      };
    }

    const saved = request.serverId ? this.getStore().getServer(request.serverId) : null;
    const now = Date.now();
    const server: McpServerRecord = {
      ...(saved ?? { id: '', description: '', enabled: false, isBuiltIn: false, createdAt: now, updatedAt: now }),
      name: request.name,
      transportType: 'stdio',
      command: request.command,
      args: request.args ?? [],
      env: request.env && Object.keys(request.env).length > 0 ? request.env : undefined,
    };

    const launchResolver = this.getLaunchResolverManager();
    const readyResolution = saved && launchResolver.canOptimize(server)
      ? launchResolver.getReadyResolution(server)
      : undefined;
    let launch: { command: string; args: string[]; env: Record<string, string> };
    if (readyResolution?.command) {
      launch = {
        command: readyResolution.command,
        args: readyResolution.args || [],
        env: buildMcpShimEnv(readyResolution.env, server.env),
      };
    } else {
      const resolvedCommand = await resolveStdioCommand(server);
      launch = {
        command: resolvedCommand.command,
        args: resolvedCommand.args,
        env: buildMcpShimEnv(resolvedCommand.env),
      };
    }

    return {
      name: server.name,
      transportType: 'stdio',
      command: launch.command,
      args: launch.args,
      // A PATH set on the server itself still wins, as it does under OpenClaw.
      env: { PATH: buildGatewayChildPath(), ...launch.env },
    };
  }

  private async getResolvedServers(): Promise<ResolvedMcpServer[]> {
    const startedAt = Date.now();
    const enabledServers = this.getStore().getEnabledServers();
    const resolved: ResolvedMcpServer[] = [];
    let optimizedCount = 0;
    let skippedCount = 0;
    let rawCount = 0;
    let builtInCount = 0;

    const electronPath = getElectronNodeRuntimePath();
    // toolFilter / supportsParallelToolCalls / timeouts ride along to openclaw.json regardless of transport.
    const passthroughFields = (server: typeof enabledServers[number]) => ({
      ...(server.toolFilter ? { toolFilter: server.toolFilter } : {}),
      ...(typeof server.supportsParallelToolCalls === 'boolean'
        ? { supportsParallelToolCalls: server.supportsParallelToolCalls }
        : {}),
      ...(server.requestTimeoutMs ? { requestTimeoutMs: server.requestTimeoutMs } : {}),
      ...(server.connectionTimeoutMs ? { connectionTimeoutMs: server.connectionTimeoutMs } : {}),
    });
    const pushRawStdioServer = async (server: typeof enabledServers[number]): Promise<void> => {
      const r = await resolveStdioCommand(server);
      resolved.push({
        id: server.id,
        name: server.name,
        transportType: 'stdio',
        command: r.command,
        args: r.args,
        env: buildMcpShimEnv(r.env),
        ...passthroughFields(server),
      });
    };

    for (const server of enabledServers) {
      if (server.transportType === 'stdio') {
        const launchResolver = this.getLaunchResolverManager();
        if (launchResolver.canOptimize(server)) {
          const readyResolution = launchResolver.getReadyResolution(server);
          if (readyResolution) {
            optimizedCount++;
            resolved.push({
              id: server.id,
              name: server.name,
              transportType: 'stdio',
              command: readyResolution.command,
              args: readyResolution.args || [],
              env: buildMcpShimEnv(readyResolution.env, server.env),
              ...passthroughFields(server),
            });
            continue;
          }

          const fingerprint = createMcpLaunchSourceFingerprint(server);
          const status = server.launchResolution?.sourceFingerprint === fingerprint
            ? server.launchResolution.status
            : McpLaunchResolutionStatus.Pending;
          if (
            status === McpLaunchResolutionStatus.Failed
            && launchResolver.shouldStartResolution(server, status)
          ) {
            skippedCount++;
            console.log(
              `[MCP] retrying stdio server "${server.name}" after recoverable managed launch resolution failure`,
            );
            this.ensureLaunchResolution(server.id, 'config-sync:recoverable-failed');
            continue;
          }
          if (
            status === McpLaunchResolutionStatus.Unsupported
            || status === McpLaunchResolutionStatus.Failed
          ) {
            rawCount++;
            if (status === McpLaunchResolutionStatus.Failed) {
              console.warn(
                `[MCP] using raw stdio command for server "${server.name}" because managed launch resolution failed`,
              );
            }
            await pushRawStdioServer(server);
            continue;
          }

          skippedCount++;
          console.log(
            `[MCP] skipping stdio server "${server.name}" while managed launch resolution is ${status}`,
          );
          if (launchResolver.shouldStartResolution(server, status)) {
            this.ensureLaunchResolution(server.id, `config-sync:${status}`);
          }
          continue;
        }

        rawCount++;
        await pushRawStdioServer(server);
      } else {
        if (server.registryId === NeteaseMail.RegistryId) {
          const config = getNeteaseMailOAuthConfig(app.isPackaged);
          const token = this.deps.getMailToken?.(server.id);
          if (!config || !matchesNeteaseMailRegistration(token, config)) continue;
          const include = getNeteaseMailNativeTools(getNeteaseMailScopes(token.scope));
          if (include.length) resolved.push({ id: server.id, name: NeteaseMail.RegistryId, transportType: 'http',
            url: config.mcpUrl, auth: McpAuthMode.OAuth, toolFilter: { include } });
          continue;
        }
        resolved.push({
          id: server.id,
          name: server.name,
          transportType: server.transportType,
          url: server.url,
          headers: remoteMcpHeaders(server.url, server.headers),
          ...(server.auth === McpAuthMode.OAuth ? { auth: McpAuthMode.OAuth } : {}),
          ...passthroughFields(server),
        });
      }
    }

    const askUserCallbackUrl = this.getAskUserCallbackUrl();
    const shouldEnableComputerUse = askUserCallbackUrl !== null
      && isComputerUseKitInstalled(this.deps.getStore())
      && isComputerUseSkillEnabled(this.deps.getStore());
    if (shouldEnableComputerUse) {
      const installResult = await installComputerUseRuntime();
      if (!installResult.success) {
        console.warn(`[MCP] failed to install Computer Use runtime: ${installResult.error || 'unknown error'}`);
      } else {
        try {
          syncComputerUseSkillFromRuntime(this.deps.getStore(), installResult.paths?.skillDir);
        } catch (error) {
          console.warn('[MCP] failed to refresh the Computer Use skill from its runtime:', error);
        }
      }
    }

    const computerUseServer = shouldEnableComputerUse
      ? resolveComputerUseMcpServer({
        askUserCallbackUrl,
        electronNodePath: electronPath,
        hostInfoUrl: this.getHostInfoUrl(),
      })
      : null;
    if (computerUseServer) {
      resolved.push({
        ...computerUseServer,
        requestTimeoutMs: computerUseServer.requestTimeoutMs ?? COMPUTER_USE_MCP_TOOL_CALL_TIMEOUT_MS,
      });
      builtInCount++;
    }

    console.log(
      `[MCP] resolved ${resolved.length}/${enabledServers.length} enabled server(s) for OpenClaw in ${Date.now() - startedAt}ms; optimized=${optimizedCount}, raw=${rawCount}, skipped=${skippedCount}, builtIn=${builtInCount}`,
    );
    return resolved;
  }
}
