import { ipcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { createSessionFromHistory } from '../../libs/cowork/historyRecovery';
import { continueLegacySession } from '../../libs/cowork/legacySessionContinuation';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';

export function registerCoworkHistoryRecoveryHandler(getStore: () => CoworkStore, getOwner: () => RemoteOwner | null,
  getEpoch: () => string, getCwd: (agentId: string) => string, getSender: () => Electron.WebContents | undefined,
  getDsh: () => DshBootstrap | null | undefined): void {
  const continuing = new Set<string>();
  ipcMain.handle(CoworkIpcChannel.ContinueLegacySession, async (event, id: string, token: string) => {
    const dsh = getDsh();
    if (event.sender !== getSender() || typeof id !== 'string' || typeof token !== 'string' || !dsh?.isReadyForTurns() || continuing.has(id)) {
      return { success: false, error: t('coworkLegacyContinuationUnavailable') };
    }
    continuing.add(id);
    try {
      const runtime = dsh.runtimeAdapter;
      await continueLegacySession(getStore(), id, token, {
        owner: getOwner, epoch: getEpoch, client: dsh.hostManager.getClient(),
        busy: () => getDsh() !== dsh || runtime.isLocallyActiveTurn(id) || runtime.hasPendingMessageEdit(id)
          || !!dsh.externalSessionSync?.hasActivePassiveFollowForCoworkSession(id),
        fork: (seq, check) => runtime.forkDshSession(id, seq, check),
        beginBinding: native => dsh.externalSessionSync?.beginRollbackBinding(native),
        persistBinding: (native, seq) => { dsh.localDshBindingStore.upsertBinding({ coworkSessionId: id, dshSessionId: native, syncedSeq: seq }); },
        rebound: old => runtime.bindContinuedDesktopSession(id, old),
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : t('coworkLegacyContinuationUnavailable') };
    } finally { continuing.delete(id); }
  });
  ipcMain.handle(CoworkIpcChannel.CreateFromHistory, (event, id: string, token: string) => {
    try {
      if (event.sender !== getSender()) throw new Error(t('coworkHistoryRecoveryChanged'));
      const session = createSessionFromHistory(getStore(), id, token, getOwner(), getEpoch(), getCwd);
      return { success: true, session };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : t('coworkHistoryRecoveryChanged') };
    }
  });
}
