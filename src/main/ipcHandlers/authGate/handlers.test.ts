import { describe, expect, test, vi } from 'vitest';

import {
  AuthAccessPolicy,
  type AuthAccessState,
  AuthGateReason,
  AuthIpcChannel,
  AuthRefreshOutcome,
  type AuthTokenRefreshResult,
} from '../../../shared/auth/constants';
import { registerAuthGateHandlers } from './handlers';

function setup() {
  const registered = new Map<string, () => unknown>();
  const currentState: AuthAccessState = {
    policy: AuthAccessPolicy.LoginRequired,
    loginRequired: true,
    blocked: true,
    reason: AuthGateReason.FirstRun,
  };
  const getAuthTokens = vi.fn<() => { accessToken: string } | null>();
  const refreshToken = vi.fn<() => Promise<AuthTokenRefreshResult>>();

  registerAuthGateHandlers({
    ipcMain: {
      handle: (channel, handler) => {
        registered.set(channel, handler as () => unknown);
      },
    },
    getAuthAccessState: () => currentState,
    getAuthTokens,
    refreshToken,
  });
  return { registered, currentState, getAuthTokens, refreshToken };
}

describe('registerAuthGateHandlers', () => {
  test('registers auth:getAccessState and returns current auth access state', () => {
    const { registered, currentState } = setup();
    const handler = registered.get(AuthIpcChannel.GetAccessState);
    expect(handler).toBeDefined();
    expect(handler?.()).toEqual(currentState);
  });

  test('returns only current credential presence for the companion', () => {
    const { registered, getAuthTokens } = setup();
    const hasToken = registered.get(AuthIpcChannel.HasAccessToken)!;
    getAuthTokens.mockReturnValueOnce(null).mockReturnValueOnce({ accessToken: '' })
      .mockReturnValueOnce({ accessToken: 'fixture' }).mockReturnValueOnce(null);
    expect(hasToken()).toBe(false);
    expect(hasToken()).toBe(false);
    expect(hasToken()).toBe(true);
    expect(hasToken()).toBe(false);
  });

  test.each(Object.values(AuthRefreshOutcome))('only exposes refresh status for %s', async outcome => {
    const { registered, refreshToken } = setup();
    refreshToken.mockResolvedValue({ outcome, accessToken: 'fixture' });
    await expect(registered.get(AuthIpcChannel.RefreshToken)!()).resolves.toStrictEqual({
      success: outcome === AuthRefreshOutcome.Success,
      outcome,
    });
  });

  test('keeps refresh exceptions private', async () => {
    const { registered, refreshToken } = setup();
    refreshToken.mockRejectedValue(new Error('private details'));
    await expect(registered.get(AuthIpcChannel.RefreshToken)!()).resolves.toStrictEqual({ success: false });
  });
});
