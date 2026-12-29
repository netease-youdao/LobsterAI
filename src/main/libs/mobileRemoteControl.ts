import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { app, safeStorage } from 'electron';

import { AgentId } from '../../shared/agent/constants';
import { explicitAgentModelSelection } from '../../shared/agent/modelSelection';
import type { AuthAccessPolicy } from '../../shared/auth/constants';
import { type CloudSyncDefaultPolicy, RemoteCommandKind, RemoteHistoryRestore, type RemoteOwner } from '../../shared/remote/constants';
import type { AgentManager } from '../agentManager';
import type { CoworkStore } from '../coworkStore';
import type { LibraryFileAccessPolicy } from '../library/libraryFileAccess';
import type { LibraryIndexService } from '../library/libraryIndexService';
import { sameOwner } from '../remote/canonical';
import { prepareDefaultWorkspace } from '../remote/defaultWorkspace';
import { InputPreparationService } from '../remote/inputPreparationService';
import { createRemoteDatabaseFence, identityDirectory, loadRemoteIdentity, RemoteIdentityError, remoteIdentityRoot } from '../remote/installationIdentity';
import { RemoteBridge } from '../remote/remoteBridge';
import { hasIdentityEvidence } from '../remote/remoteIdentityRecovery';
import { RemoteImageDecoder } from '../remote/remoteImageDecoder';
import {
  classifyRemoteInitializationDiagnostic,
  RemoteInitializationError,
  RemoteInitializationStage,
  RemoteInitializationStageError,
} from '../remote/remoteInitialization';
import { listRemoteInputModels } from '../remote/remoteInputModels';
import { RemoteModelCatalog } from '../remote/remoteModelCatalog';
import { remoteNetworkTransport } from '../remote/remoteNetworkTransport';
import { backUpActiveOsCryptKey } from '../remote/remoteOsCryptKeyBackupLifecycle';
import { profileCipher } from '../remote/remoteProfileCipher';
import { RemoteRegistrationIdentityStore } from '../remote/remoteRegistrationIdentity';
import { RemoteSecurityCoordinator } from '../remote/remoteSecurityCoordinator';
import { RemoteSecurityJournal, RemoteSecurityJournalWorkerIo } from '../remote/remoteSecurityJournal';
import { remoteLogMessage } from '../remote/remoteSyncLog';
import type { SessionCommandService } from '../remote/sessionCommandService';
import type { SessionDeletionService } from '../remote/sessionDeletionService';
import type { LobsterScheduler } from '../scheduledTask/lobsterScheduler';
import type { CoworkEngineRouter } from './agentEngine';
import { type AgentSettingsFactoryOptions,createAgentSettingsService } from './agentSettings/factory';
import type { AuthFetch } from './authSessionManager';
import { attachDshRemoteAgentSettingsReader } from './dsh/dshRemoteAgentSettingsTool';

interface MobileRemoteDependencies {
  store(): CoworkStore;
  commands(): SessionCommandService;
  runtime(): CoworkEngineRouter;
  deletion(): SessionDeletionService;
  agents(): AgentManager;
  settingsRuntime: AgentSettingsFactoryOptions['runtime'];
  assertSettingsTurn(sessionId: string, requestId: string, agentId: string): void;
  syncSettings: AgentSettingsFactoryOptions['syncAndConfirmConfig'];
  agentWorkspace(id: string): string;
  notifyAgents(): void;
  onReadEvent?(event: import('../../shared/remote/constants').RemoteReadEvent): void;
  library(): LibraryIndexService | null;
  captureFile: LibraryFileAccessPolicy['capture'];
  owner(): RemoteOwner | null;
  displayOwner(): RemoteOwner | null;
  routeEpoch(): number;
  token(): string | null;
  endpoint(): string;
  headers(): Record<string, string>;
  fetchWithAuth(url: string, options?: RequestInit, transport?: AuthFetch): Promise<Response>;
  defaultModel(): string;
  defaultCwd(agentId?: string): string;
  scheduler?(): LobsterScheduler | null;
  expertEndpoint(): string;
  expertAvatar(url: string): string | null;
  hasLock: boolean;
  disposeSecurity(register: () => void): void;
  supportsCommand(type: string): boolean;
  supportsQuestions(): boolean | undefined;
  getAuthAccessPolicy(): AuthAccessPolicy;
  getCloudSyncDefaultPolicy(): CloudSyncDefaultPolicy;
  changed(): void;
}

function canonicalizeUnderRoot(targetPath: string, rawRoot: string, canonicalRoot: string): string {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRawRoot = path.resolve(rawRoot);
  const relative = path.relative(resolvedRawRoot, resolvedTarget);
  if (relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) {
    return relative ? path.join(canonicalRoot, relative) : canonicalRoot;
  }
  return targetPath;
}

export function buildMobileRemoteBridge(deps: MobileRemoteDependencies): RemoteBridge {
  const { store: getCoworkStore, owner: getCurrentRemoteOwner, endpoint: getServerApiBaseUrl, defaultModel: resolveDefaultAgentModelRef } = deps;
  const commands = deps.commands();
  let remoteBridge: RemoteBridge | undefined;
  const cleanup: Array<() => void> = [];
  let stage: RemoteInitializationStage = RemoteInitializationStage.SyncSchema;
  try {
    getCoworkStore().remote.initializeSynchronization();
    // Missing ciphertext is not a fresh installation when the database already has security evidence.
    stage = RemoteInitializationStage.Identity;
    const remoteStore = getCoworkStore().remote;
    const namespace = remoteStore.get<string>(RemoteHistoryRestore.NamespaceKey);
    const rawUserData = app.getPath('userData');
    const identityRoot = remoteIdentityRoot(app.getPath('appData'), namespace);
    const activeIdentityDir = identityDirectory(identityRoot, rawUserData);
    const cipher = profileCipher(activeIdentityDir, safeStorage);
    const identity = loadRemoteIdentity(identityRoot, rawUserData, cipher, !hasIdentityEvidence(remoteStore));
    stage = RemoteInitializationStage.Fence;
    const fence = createRemoteDatabaseFence(identityRoot, rawUserData, cipher, identity);
    if (process.platform === 'win32') {
      try { backUpActiveOsCryptKey(activeIdentityDir, rawUserData); }
      catch { /* Best-effort key ring backup cannot block normal remote initialization. */ }
    }
    const canonicalUserData = fs.realpathSync(rawUserData);
    stage = RemoteInitializationStage.SecurityJournal;
    const profile = crypto.createHash('sha256').update(canonicalUserData).digest('hex');
    const journal = new RemoteSecurityJournal(identity, new RemoteSecurityJournalWorkerIo(path.join(identityRoot, 'LobsterAI-remote-identity', profile, 'security-v1')), deps.hasLock);
    cleanup.push(() => journal.close());
    const security = new RemoteSecurityCoordinator(getCoworkStore().remote, journal, identity, fence.checkpoint);
    cleanup.push(() => security.close());
    const models = new RemoteModelCatalog(getCoworkStore().remote, () => listRemoteInputModels({
      token: deps.token(), baseURL: getServerApiBaseUrl(),
    }), () => remoteBridge?.getSyncTargetId() ?? null);
    stage = RemoteInitializationStage.AgentSettings;
    let agentSettings: ReturnType<typeof createAgentSettingsService> | undefined;
    try {
      agentSettings = createAgentSettingsService({
        stateDir: canonicalUserData,
        trustedRoot: canonicalUserData,
        getWorkspaceDir: id => canonicalizeUnderRoot(deps.agentWorkspace(id), rawUserData, canonicalUserData),
        journalDir: path.join(canonicalUserData, 'agent-settings'),
        protection: safeStorage,
        agents: deps.agents(), store: getCoworkStore(), models, runtime: deps.settingsRuntime,
        getDefaultModel: resolveDefaultAgentModelRef, access: () => remoteBridge?.agentSettingsProtocol() ?? null,
        onAgentUpdated: deps.notifyAgents, syncAndConfirmConfig: deps.syncSettings,
        authorizeConversation: () => { throw new Error('CONVERSATION_CHANGE_UNAVAILABLE'); },
      });
    } catch (error) {
      const diagnostic = classifyRemoteInitializationDiagnostic(error, RemoteInitializationStage.AgentSettings);
      const fields = { event: 'desktop.remote_agent_settings_disabled', ...diagnostic };
      remoteLogMessage('warn', '[RemoteAgentSettings]', fields);
      console.warn('[RemoteAgentSettings] Disabled remote agent settings after local initialization failed', fields);
    }
    const imageDecoder = new RemoteImageDecoder();
    const preparations = new InputPreparationService({
      store: getCoworkStore(), models, cacheRoot: path.join(rawUserData, 'remote-inputs'),
      getOwner: getCurrentRemoteOwner, getDefaultModel: resolveDefaultAgentModelRef,
      getTargetId: () => remoteBridge?.getSyncTargetId() ?? null,
      getAgentCatalog: () => remoteBridge?.getInputAgentCatalog() || null,
      createImagePreview: (filePath, context) => imageDecoder.preview(filePath, context!),
      convertImage: (filePath, _mimeType, targetPath, maximumBytes, context) => imageDecoder.convert(filePath, targetPath, maximumBytes, context!),
    });
    commands.configureInput({ models, preparations, getDefaultModel: resolveDefaultAgentModelRef, getDeviceId: () => remoteBridge?.state().deviceId,
      getTargetId: () => remoteBridge?.getSyncTargetId() ?? null });
    stage = RemoteInitializationStage.RegistrationStore;
    const registrationIdentities = new RemoteRegistrationIdentityStore(identityRoot, rawUserData, cipher, identity);
    stage = RemoteInitializationStage.BridgeConstruct;
    remoteBridge = new RemoteBridge({
      onReadEvent: deps.onReadEvent,
      desktopSchedules: deps.scheduler ? { scheduler: deps.scheduler, cipher, defaultCwd: deps.defaultCwd } : undefined,
      security, requiresExplicitEnable: !!namespace,
      recoveredStartupHistory: !!namespace && remoteStore.get(RemoteHistoryRestore.StartupHistoryRecovered) === true,
      getAuthAccessPolicy: deps.getAuthAccessPolicy,
      getCloudSyncDefaultPolicy: deps.getCloudSyncDefaultPolicy,
      defaultRemoteControlEnabled: false,
      ...(agentSettings ? { agentSettings: { ...agentSettings, conversationReady: () => false } } : {}),
      createSocket: url => remoteNetworkTransport.socket(url),
      deletion: { service: deps.deletion(), runtime: deps.runtime(), reconcileStop: id => commands.reconcileSession(id) },
      input: { models, preparations, refreshSessionModel: sessionId => { commands.recordCurrentInputModel(sessionId); } },
      files: {
        cacheRoot: path.join(rawUserData, 'remote-file-uploads'), access: filePath => deps.captureFile(filePath),
        recordArtifact: async (candidate, owner, assertCurrent, validateIndexed) => {
          assertCurrent();
          const libraryIndexService = deps.library();
          if (!libraryIndexService) return false;
          const result = await libraryIndexService.recordCandidates([candidate], owner, assertCurrent, validateIndexed);
          assertCurrent();
          return result.recorded === 1;
        },
      },
      getAgentDefaultInput: (owner, deviceId, agentId) => {
        try {
          const agent = getCoworkStore().getVisibleAgent(agentId, owner);
          const explicit = explicitAgentModelSelection(agent);
          const resolved = models.resolveRuntime(owner, deviceId, explicit?.model || resolveDefaultAgentModelRef());
          const thinking = (explicit ? explicit.thinkingLevel : getCoworkStore().getVisibleAgent(AgentId.Main, owner)?.thinkingLevel) || resolved.item.thinking.default || null;
          return { modelRef: resolved.item.modelRef, modelVersion: resolved.item.version,
            thinkingLevel: thinking && resolved.item.thinking.options.includes(thinking) ? thinking : null };
        } catch { return { modelRef: null, modelVersion: null, thinkingLevel: null }; }
      },
      agentOwnership: getCoworkStore().agentOwnership,
      expertAvatars: {
        getEndpoint: deps.expertEndpoint,
        resolveIcon: url => deps.expertAvatar(url),
      },
      registrationIdentities,
      store: getCoworkStore().remote, identity, getOwner: getCurrentRemoteOwner, getDisplayOwner: deps.displayOwner, getApiBaseUrl: getServerApiBaseUrl,
      getRouteEpoch: deps.routeEpoch,
      metadata: { name: os.hostname(), hostName: os.hostname(), instanceLabel: path.basename(rawUserData),
        platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', appVersion: app.getVersion() },
      request: async (owner, pathname, init) => {
        if (!sameOwner(owner, getCurrentRemoteOwner())) throw new Error('Account changed');
        return deps.fetchWithAuth(`${getServerApiBaseUrl()}${pathname}`, { ...init, headers: { ...deps.headers(), ...init.headers } }, remoteNetworkTransport.queuedFetch);
      },
      getAgentWorkspace: async agentId => {
        const agent = getCoworkStore().getVisibleAgent(agentId, getCurrentRemoteOwner());
        const configured = agent?.workingDirectory?.trim() || getCoworkStore().getConfig().workingDirectory.trim();
        const candidate = configured ? path.resolve(configured) : '';
        try {
          if (!agent || !candidate || !(await fs.promises.stat(candidate)).isDirectory()) throw new Error('Workspace unavailable');
          await fs.promises.access(candidate, fs.constants.R_OK | fs.constants.W_OK);
          const canonicalPath = await fs.promises.realpath(candidate);
          return { path: canonicalPath, name: path.basename(canonicalPath) || os.hostname(), available: true };
        } catch {
          return { path: candidate, name: path.basename(candidate) || os.hostname(), available: false };
        }
      },
      getDefaultWorkspace: async () => {
        const candidate = path.resolve(deps.defaultCwd());
        try {
          return { ...await prepareDefaultWorkspace(candidate, path.join(os.homedir(), 'lobsterai', 'project')), available: true };
        } catch {
          return { path: candidate, name: path.basename(candidate) || os.hostname(), available: false };
        }
      },
      onStateChange: deps.changed,
      runSessionTransaction: operation => getCoworkStore().runSessionTransaction(operation),
      verifyPreparation: (command, owner, workspace, check) => commands.verifyPreparation(command, owner, workspace, check),
      prepare: (command, owner, workspace) => commands.prepare(command, owner, workspace),
      execute: (entry, stillPermitted) => commands.execute(entry, stillPermitted),
      supportsCommand: deps.supportsCommand,
      supportsQuestions: deps.supportsQuestions,
      reconcileQuestion: entry => commands.reconcileQuestion(entry),
      supportsDualApproval: () => deps.supportsCommand(RemoteCommandKind.ApprovalResponse),
      configureDualApproval: options => deps.runtime().configureDualApproval?.(options),
      reconcileApproval: entry => commands.reconcileApproval(entry),
      onAccountChange: (previous, current) => commands.accountChanged(previous, current),
    });
    cleanup.push(() => remoteBridge?.stop());
    stage = RemoteInitializationStage.BridgeStart;
    remoteBridge.start();
    stage = RemoteInitializationStage.SettingsReader;
    const detachSettingsReader = attachDshRemoteAgentSettingsReader({
      store: getCoworkStore(), owner: getCurrentRemoteOwner, routeEpoch: deps.routeEpoch,
      protocol: () => remoteBridge?.agentSettingsProtocol() ?? null, assertActiveTurn: deps.assertSettingsTurn,
      schedules: () => remoteBridge?.desktopSchedules,
    });
    cleanup.push(detachSettingsReader);
    deps.disposeSecurity(() => { detachSettingsReader(); security.close(); });
    return remoteBridge;
  } catch (error) {
    for (const close of cleanup.reverse()) {
      try { close(); } catch { /* Preserve the initialization failure. */ }
    }
    if (error instanceof RemoteIdentityError || error instanceof RemoteInitializationError || error instanceof RemoteInitializationStageError) {
      throw error;
    }
    throw new RemoteInitializationStageError(stage, error);
  }
}
