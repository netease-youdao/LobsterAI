import fs from 'node:fs';
import path from 'node:path';

import { dialog, ipcMain, type WebContents } from 'electron';

import type { RemoteConnectionOperationRequest, RemoteConnectionRemoveRequest, RemoteConnectionResumeRequest, RemoteConnectionsRequest } from '../../../shared/remote/connections';
import { type RemoteConfigureRequest, RemoteInitializationFailure, RemoteIpc, type RemoteOwner, RemoteSettingsError, type RemoteSettingsState } from '../../../shared/remote/constants';
import { type DesktopDeliveryRequest, DesktopDeliveryState } from '../../../shared/remote/desktopDelivery';
import { RemoteTelemetryEvent, RemoteTelemetryIpc } from '../../../shared/remote/telemetry';
import { validRemoteTelemetryUi } from '../../../shared/remote/telemetryUi';
import { sameOwner } from '../../remote/canonical';
import { configureRemoteSettings } from '../../remote/configureRemoteSettings';
import type { RemoteBridge } from '../../remote/remoteBridge';
import { withRemoteConnectionAccount } from '../../remote/remoteConnectionIpc';
import { RemoteInitializationError} from '../../remote/remoteInitialization';
import { remotePerformance, RemotePerformanceStage } from '../../remote/remotePerformanceLog';
import type { RemoteSettingsController } from '../../remote/remoteSettingsController';
import { captureRemoteTelemetry } from '../../remote/remoteTelemetry';
import { isMainWindowRequest,mainWindowHandler } from '../mainWindowIpc';

export function registerRemoteHandlers(deps: {
  sender(): WebContents | undefined;
  owner(): RemoteOwner | null;
  epoch(): string;
  state(): RemoteSettingsState;
  sampleDisplay(): void;
  disable(): Promise<void>;
  controller(): RemoteSettingsController | null;
  bridge(retry?: boolean): RemoteBridge;
  recoverForEnable(): Promise<RemoteBridge>;
  hasBridge?(): boolean;
  retryAccount(): Promise<void>;
  onCloudSyncEnabled?(owner: RemoteOwner): void;
}): void {
  const { owner: getCurrentRemoteOwner, epoch: getRemoteAccountEpoch, state: readRemoteState, bridge: initializeRemoteBridge } = deps;
  let disableRevision = 0;
  const handle = mainWindowHandler(deps.sender);
  handle(RemoteIpc.DesktopDelivery, async (_event, input: DesktopDeliveryRequest) => {
    const epoch = getRemoteAccountEpoch(), owner = getCurrentRemoteOwner();
    const current = () => !!owner && !!epoch && input?.expectedAccountEpoch === epoch
      && epoch === getRemoteAccountEpoch() && sameOwner(owner, getCurrentRemoteOwner());
    const unavailable = { state: DesktopDeliveryState.Unavailable };
    if (!current() || deps.hasBridge?.() === false) return unavailable;
    const result = await initializeRemoteBridge().desktopDelivery(input, current);
    return current() ? result : unavailable;
  });
  handle(RemoteIpc.State, (_event, details?: boolean) => {
    if (details === true) deps.sampleDisplay();
    return deps.controller()?.state() ?? readRemoteState();
  });
  ipcMain.on(RemoteTelemetryIpc.Ui, (event, input: unknown) => {
    if (!isMainWindowRequest(deps.sender(), event) || !validRemoteTelemetryUi(input)
      || input.expectedAccountEpoch !== getRemoteAccountEpoch()) return;
    captureRemoteTelemetry().emit(RemoteTelemetryEvent.Ui, { uiInteractionId: input.uiInteractionId,
      uiAction: input.uiAction, uiStage: input.uiStage, surface: input.surface, outcome: input.outcome });
  });
  const connectionAccount = { getAccountEpoch: getRemoteAccountEpoch, getOwner: getCurrentRemoteOwner };
  handle(RemoteIpc.Connections, (_event, input: RemoteConnectionsRequest) => withRemoteConnectionAccount(input, connectionAccount,
    () => {
      const currentState = readRemoteState();
      if (!(currentState.cloudSyncEnabled ?? currentState.enabled) && !deps.hasBridge?.()) {
        return Promise.resolve({
          supported: false,
          observedAt: new Date().toISOString(),
          presenceAvailable: false,
          quota: { maxOnlineDesktops: 0, onlineSlotsUsed: null, scope: '' },
          currentDevice: null,
          connections: [],
        });
      }
      return remotePerformance.async(RemotePerformanceStage.RemoteConnections, () => initializeRemoteBridge().queryConnections());
    }));
  handle(RemoteIpc.RemoveConnection, (_event, input: RemoteConnectionRemoveRequest) => withRemoteConnectionAccount(input, connectionAccount,
    () => remotePerformance.async(RemotePerformanceStage.RemoteConnections, () => initializeRemoteBridge().removeConnection(input))));
  handle(RemoteIpc.ResumeConnection, (_event, input: RemoteConnectionResumeRequest) => withRemoteConnectionAccount(input, connectionAccount,
    () => remotePerformance.async(RemotePerformanceStage.RemoteConnections, () => initializeRemoteBridge().resumeCurrentConnection(input))));
  handle(RemoteIpc.ConnectionOperation, (_event, input: RemoteConnectionOperationRequest) => withRemoteConnectionAccount(input, connectionAccount,
    () => remotePerformance.async(RemotePerformanceStage.RemoteConnections, () => initializeRemoteBridge().queryConnectionOperation(input.requestId))));

  handle(RemoteIpc.Configure, (_event, input: RemoteConfigureRequest) => configureRemoteSettings(input, {
    getAccountEpoch: getRemoteAccountEpoch,
    getOwner: getCurrentRemoteOwner,
    getController: deps.controller,
    selectWorkspace: async () => {
      const selection = await dialog.showOpenDialog({ properties: ['openDirectory'] });
      return !selection.canceled && selection.filePaths[0]
        ? { name: path.basename(selection.filePaths[0]), path: await fs.promises.realpath(selection.filePaths[0]) } : undefined;
    },
    configureRemote: async changes => {
      const disablingSync = changes.enabled === false || changes.cloudSyncEnabled === false;
      if (disablingSync) disableRevision++;
      if (disablingSync && changes.remoteControlEnabled !== true && changes.name === undefined && !changes.retry && !changes.retryFiles && !changes.workspace
        && !changes.removeWorkspaceId && !changes.reregister && !changes.retrySessionId) return deps.disable();
      try {
        const enabling = changes.cloudSyncEnabled === true || changes.enabled === true || changes.remoteControlEnabled === true;
        const revision = disableRevision;
        if (changes.retry || enabling) {
          const epoch = getRemoteAccountEpoch();
          const owner = getCurrentRemoteOwner();
          // Join the in-flight account isolation, or retry its last failed attempt on this user action.
          try { await deps.retryAccount(); }
          catch { throw new Error(RemoteSettingsError.AccountNotReady); }
          if (epoch !== getRemoteAccountEpoch() || !sameOwner(owner, getCurrentRemoteOwner())) throw new Error(RemoteSettingsError.AccountChanged);
          if (enabling && revision !== disableRevision) throw new Error('Remote enable superseded');
        }
        const configureEpoch = getRemoteAccountEpoch();
        const configureOwner = getCurrentRemoteOwner();
        const previousState = deps.controller()?.state() ?? deps.state?.();
        const wasCloudSyncEnabled = Boolean(previousState?.cloudSyncEnabled ?? previousState?.enabled);
        const currentFailure = previousState?.initializationFailure;
        const manualInitialize = changes.retry === true || (enabling && (
          currentFailure === RemoteInitializationFailure.DependencyUnavailable
          || currentFailure === RemoteInitializationFailure.SecureStorageUnavailable
          || currentFailure === RemoteInitializationFailure.LocalStorageUnavailable
        ));
        let bridge: RemoteBridge;
        try { bridge = remotePerformance.sync(RemotePerformanceStage.RemoteInitialize, () => initializeRemoteBridge(manualInitialize)); }
        catch (error) {
          if (!(error instanceof RemoteInitializationError) || error.failure !== RemoteInitializationFailure.IdentityUnreadable
            || !(changes.cloudSyncEnabled === true || changes.enabled === true)) throw error;
          bridge = await deps.recoverForEnable();
          if (configureEpoch !== getRemoteAccountEpoch()) throw new Error(RemoteSettingsError.AccountChanged);
        }
        if (enabling && revision !== disableRevision) throw new Error('Remote enable superseded');
        const configured = await remotePerformance.async(RemotePerformanceStage.RemoteConfigure, () => bridge.configure(changes));
        const nextState = deps.controller()?.state() ?? readRemoteState();
        const isNowCloudSyncEnabled = Boolean(nextState?.cloudSyncEnabled ?? nextState?.enabled);
        if (
          !wasCloudSyncEnabled
          && isNowCloudSyncEnabled
          && !nextState?.recoveryNewTasksOnly
          && configureOwner
          && configureEpoch === getRemoteAccountEpoch()
          && sameOwner(configureOwner, getCurrentRemoteOwner())
        ) {
          try { deps.onCloudSyncEnabled?.(configureOwner); }
          catch (error) { console.warn('[CloudSync] Post-enable agent restoration failed:', error); }
        }
        return configured;
      } catch (error) {
        // A failed pure recheck returns the precise offline state, never a successful reconnect.
        if (error instanceof RemoteInitializationError && changes.retry && changes.enabled === undefined
          && changes.cloudSyncEnabled === undefined && changes.remoteControlEnabled === undefined
          && changes.name === undefined && !changes.workspace && !changes.removeWorkspaceId
          && !changes.retryFiles && !changes.reregister && !changes.retrySessionId) return Promise.resolve();
        throw error;
      }
    },
  }));
  handle(RemoteIpc.Decide, async (_event, requestId: string, decision: 'approve' | 'deny', expectedAccountEpoch: string) => {
    if (expectedAccountEpoch !== deps.epoch()) throw new Error('Account changed');
    if (typeof requestId !== 'string' || !['approve', 'deny'].includes(decision)) throw new Error('Invalid access decision');
    const owner = deps.owner();
    const epoch = deps.epoch();
    if (!owner) throw new Error('Sign in before configuring remote access');
    await initializeRemoteBridge().decide(requestId, decision);
    if (epoch !== deps.epoch() || !sameOwner(owner, deps.owner())) throw new Error('Account changed');
    return deps.controller()?.state() ?? readRemoteState();
  });
}
