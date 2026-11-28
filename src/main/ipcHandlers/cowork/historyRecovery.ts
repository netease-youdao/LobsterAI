import { ipcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { createSessionFromHistory } from '../../libs/cowork/historyRecovery';

export function registerCoworkHistoryRecoveryHandler(getStore: () => CoworkStore, getOwner: () => RemoteOwner | null,
  getEpoch: () => string, getCwd: () => string, getSender: () => Electron.WebContents | undefined): void {
  ipcMain.handle(CoworkIpcChannel.CreateFromHistory, (event, id: string, token: string) => {
    try {
      if (event.sender !== getSender()) throw new Error(t('coworkHistoryRecoveryChanged'));
      const session = createSessionFromHistory(getStore(), id, token, getOwner(), getEpoch(), getCwd());
      return { success: true, session };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : t('coworkHistoryRecoveryChanged') };
    }
  });
}
