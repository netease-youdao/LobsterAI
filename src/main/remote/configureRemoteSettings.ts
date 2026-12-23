import { type RemoteConfigureRequest, type RemoteOwner, RemoteSettingsError, type RemoteSettingsState } from '../../shared/remote/constants';
import type { RemoteSettingsController } from './remoteSettingsController';

interface ConfigureDependencies {
  getAccountEpoch(): string;
  getOwner(): RemoteOwner | null;
  getController(): RemoteSettingsController | null;
  selectWorkspace(): Promise<{ name: string; path: string } | undefined>;
  configureRemote(changes: {
    enabled?: boolean; cloudSyncEnabled?: boolean; remoteControlEnabled?: boolean;
    name?: string; workspace?: { name: string; path: string };
    removeWorkspaceId?: string; retry?: boolean; retryFiles?: boolean; reregister?: boolean; resetIdentity?: boolean; retrySessionId?: string;
  }): Promise<unknown>;
}

/** Fences settings IPC work across queued requests, directory dialogs and bridge completion. */
export async function configureRemoteSettings(
  input: RemoteConfigureRequest,
  deps: ConfigureDependencies,
): Promise<RemoteSettingsState> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid remote settings');
  const accountEpoch = deps.getAccountEpoch();
  if (input.expectedAccountEpoch !== undefined && input.expectedAccountEpoch !== accountEpoch) {
    throw new Error(RemoteSettingsError.AccountChanged);
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('Invalid remote enabled setting');
  if (input.cloudSyncEnabled !== undefined && typeof input.cloudSyncEnabled !== 'boolean') throw new Error('Invalid cloud sync setting');
  if (input.remoteControlEnabled !== undefined && typeof input.remoteControlEnabled !== 'boolean') throw new Error('Invalid remote control setting');
  if (input.cloudSyncEnabled === false && input.remoteControlEnabled === true) throw new Error(RemoteSettingsError.CloudSyncRequired);
  if (input.enabled === false && input.remoteControlEnabled === true) throw new Error(RemoteSettingsError.CloudSyncRequired);
  if (input.retry !== undefined && typeof input.retry !== 'boolean') throw new Error('Invalid retry setting');
  if (input.retryFiles !== undefined && typeof input.retryFiles !== 'boolean') throw new Error('Invalid file retry setting');
  if (input.retrySessionId !== undefined && (!input.expectedAccountEpoch || typeof input.retrySessionId !== 'string'
    || !/^[A-Za-z0-9_-]{1,128}$/.test(input.retrySessionId))) throw new Error('Invalid task retry setting');
  if (input.reregister !== undefined && (typeof input.reregister !== 'boolean' || !input.expectedAccountEpoch)) throw new Error('Invalid registration recovery request');
  if (input.resetIdentity !== undefined && (typeof input.resetIdentity !== 'boolean' || !input.expectedAccountEpoch)) {
    throw new Error('Invalid identity reset request');
  }
  if (input.resetIdentity && (input.enabled !== undefined || input.cloudSyncEnabled !== undefined
    || input.remoteControlEnabled !== undefined || input.keepAwakeEnabled !== undefined || input.name !== undefined
    || input.addWorkspace || input.removeWorkspaceId !== undefined || input.retry || input.retryFiles
    || input.reregister || input.retrySessionId !== undefined)) {
    throw new Error('Invalid identity reset request');
  }
  const actor = deps.getOwner();
  if (!actor) throw new Error('Sign in before configuring remote access');
  const owner = { ...actor };
  const controller = deps.getController();
  if (!controller) throw new Error('Remote settings are not initialized');
  const assertCurrent = () => {
    const current = deps.getOwner();
    if (deps.getAccountEpoch() !== accountEpoch || !current
      || current.userId !== owner.userId || current.scopeKey !== owner.scopeKey) {
      throw new Error(RemoteSettingsError.AccountChanged);
    }
  };

  try {
    assertCurrent();
    const workspace = input.addWorkspace ? await deps.selectWorkspace() : undefined;
    assertCurrent();
    if (input.keepAwakeEnabled !== undefined) controller.setKeepAwake(input.keepAwakeEnabled);
    assertCurrent();
    if (input.retry) controller.restoreKeepAwake();
    assertCurrent();
    if (input.keepAwakeEnabled !== undefined && input.enabled === undefined
      && input.cloudSyncEnabled === undefined && input.remoteControlEnabled === undefined
      && input.name === undefined
      && !input.retry && !input.retryFiles && !input.reregister && !input.resetIdentity && !input.retrySessionId && !input.addWorkspace && !input.removeWorkspaceId) return controller.state();
    await deps.configureRemote({
      enabled: input.enabled,
      ...(input.cloudSyncEnabled !== undefined ? { cloudSyncEnabled: input.cloudSyncEnabled } : {}),
      ...(input.remoteControlEnabled !== undefined ? { remoteControlEnabled: input.remoteControlEnabled } : {}),
      name: input.name, workspace,
      removeWorkspaceId: input.removeWorkspaceId, retry: input.retry,
      ...(input.retryFiles ? { retryFiles: true } : {}),
      ...(input.reregister ? { reregister: true } : {}),
      ...(input.resetIdentity ? { resetIdentity: true } : {}),
      ...(input.retrySessionId !== undefined ? { retrySessionId: input.retrySessionId } : {}),
    });
    assertCurrent();
    controller.notify();
    return controller.state();
  } catch (error) {
    assertCurrent();
    throw error;
  }
}
