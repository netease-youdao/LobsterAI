import type { IpcMain } from 'electron';

import {
  type AuthAccessState,
  AuthIpcChannel,
  AuthRefreshOutcome,
  type AuthRefreshResponse,
  type AuthTokenRefreshResult,
} from '../../../shared/auth/constants';

export interface AuthGateHandlerDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  getAuthAccessState: () => AuthAccessState;
  getAuthTokens: () => { accessToken: string } | null;
  refreshToken: () => Promise<AuthTokenRefreshResult>;
}

export function registerAuthGateHandlers(deps: AuthGateHandlerDeps): void {
  deps.ipcMain.handle(AuthIpcChannel.GetAccessState, () => deps.getAuthAccessState());
  deps.ipcMain.handle(AuthIpcChannel.HasAccessToken, () => Boolean(deps.getAuthTokens()?.accessToken));
  deps.ipcMain.handle(AuthIpcChannel.RefreshToken, async (): Promise<AuthRefreshResponse> => {
    try {
      const { outcome } = await deps.refreshToken();
      return { success: outcome === AuthRefreshOutcome.Success, outcome };
    } catch {
      return { success: false };
    }
  });
}
