import { ipcMain } from 'electron';

import { AgentId } from '../../../shared/agent/constants';
import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import {
  deleteRecoveredSteer,
  listRecoveredSteers,
  onRecoveredSteersChanged,
  prepareRecoveredSteer,
  type SteerAttachmentDeps,
} from '../../libs/dsh/dshRecoveredSteers';

export function registerRecoveredSteers(getStore: () => CoworkStore, getOwner: () => RemoteOwner | null,
  getEpoch: () => string, getSender: () => Electron.WebContents | undefined,
  deps: SteerAttachmentDeps & { canAccessStore: () => boolean }): void {
  function guard(event: Electron.IpcMainInvokeEvent, sessionId: string) {
    const epoch = getEpoch();
    const check = () => {
      // Attachment staging can resume after shutdown has closed the account store.
      if (!deps.canAccessStore()) throw new Error(t('coworkUnsentRetryUnavailable'));
      if (getEpoch() !== epoch || getSender() !== event.sender || typeof sessionId !== 'string') throw new Error(t('authAccountChanged'));
      const store = getStore();
      const actor = getOwner();
      store.remote.assertActor(sessionId, actor);
      store.remote.assertNoDeletionEffect(sessionId);
      const session = store.getSession(sessionId, 0);
      if (!session) throw new Error(t('coworkUnsentRetryUnavailable'));
      store.assertAgentAccess(session.agentId || AgentId.Main, actor);
    };
    check();
    return check;
  }

  onRecoveredSteersChanged((id, clientIds) => {
    if (!deps.canAccessStore()) return;
    const sender = getSender();
    if (sender && !sender.isDestroyed()) sender.send(CoworkIpcChannel.RecoveredSteersChanged, id, clientIds);
  });
  ipcMain.handle(CoworkIpcChannel.ListRecoveredSteers, (event, sessionId: string) => {
    // Hidden windows can still deliver queued refreshes after SQLite closes.
    if (!deps.canAccessStore()) return [];
    guard(event, sessionId);
    return listRecoveredSteers(getStore().remote, sessionId);
  });
  ipcMain.handle(CoworkIpcChannel.PrepareRecoveredSteer, (event, sessionId: string, id: string) => {
    const check = guard(event, sessionId);
    if (typeof id !== 'string') throw new Error(t('coworkUnsentRetryUnavailable'));
    return prepareRecoveredSteer(getStore().remote, sessionId, id, deps, check);
  });
  ipcMain.handle(CoworkIpcChannel.DeleteRecoveredSteer, (event, sessionId: string, id: string) => {
    guard(event, sessionId);
    if (typeof id !== 'string') throw new Error(t('coworkUnsentRetryUnavailable'));
    deleteRecoveredSteer(getStore().remote, sessionId, id);
  });
}
