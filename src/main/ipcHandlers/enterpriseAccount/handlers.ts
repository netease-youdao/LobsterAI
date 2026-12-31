import { ipcMain } from 'electron';

import type { EnterpriseQuotaRequestType } from '../../../shared/enterpriseAccount/constants';
import { EnterpriseAccountIpcChannel } from '../../../shared/enterpriseAccount/constants';
import type {
  AccountSwitchSession,
  AccountSwitchTicket,
  EnterpriseAccountContextResult,
  EnterpriseAccountIdentitiesResult,
  EnterpriseQuotaRequestResult,
} from '../../../shared/enterpriseAccount/types';

export interface EnterpriseAccountHandlerDeps {
  getContext: () => Promise<EnterpriseAccountContextResult>;
  getSwitchSessions: () => AccountSwitchSession[] | null;
  prepareSwitch: (enterpriseId: number | null) => Promise<AccountSwitchTicket>;
  getIdentities: () => Promise<EnterpriseAccountIdentitiesResult>;
  requestQuotaIncrease: (
    enterpriseId: number,
    requestType: EnterpriseQuotaRequestType,
  ) => Promise<EnterpriseQuotaRequestResult>;
}

export function registerEnterpriseAccountHandlers(
  deps: EnterpriseAccountHandlerDeps,
): void {
  ipcMain.handle(
    EnterpriseAccountIpcChannel.GetContext,
    () => deps.getContext(),
  );
  ipcMain.handle(EnterpriseAccountIpcChannel.GetSwitchSessions, () => deps.getSwitchSessions());
  ipcMain.handle(EnterpriseAccountIpcChannel.PrepareSwitch, (_event, enterpriseId: number | null) => (
    deps.prepareSwitch(enterpriseId)
  ));
  ipcMain.handle(
    EnterpriseAccountIpcChannel.GetIdentities,
    () => deps.getIdentities(),
  );
  ipcMain.handle(
    EnterpriseAccountIpcChannel.RequestQuotaIncrease,
    (_event, enterpriseId: number, requestType: EnterpriseQuotaRequestType) => (
      deps.requestQuotaIncrease(enterpriseId, requestType)
    ),
  );
}
