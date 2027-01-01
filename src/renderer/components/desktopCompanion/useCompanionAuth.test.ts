// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import { type AuthSessionChangedEvent, AuthSessionChangeReason, AuthSessionStatus } from '../../../shared/auth/constants';
import { useCompanionAuth } from './useCompanionAuth';

function Selection() {
  const { isLoggedIn } = useCompanionAuth();
  return String(isLoggedIn);
}

test('companion refreshes on focus and ignores a pending credential check after logout', async () => {
  const hasAccessToken = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
  let onSessionChanged!: (event: AuthSessionChangedEvent) => void;
  const offSession = vi.fn();
  const offQuota = vi.fn();
  const previous = window.electron;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.electron = {
    auth: {
      hasAccessToken,
      onSessionChanged: (listener: typeof onSessionChanged) => {
        onSessionChanged = listener;
        return offSession;
      },
      onQuotaChanged: () => offQuota,
    },
  } as unknown as typeof window.electron;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(Selection)); });
    expect(container.textContent).toBe('false');

    hasAccessToken.mockResolvedValue(true);
    await act(async () => {
      onSessionChanged({ status: AuthSessionStatus.Authenticated, reason: AuthSessionChangeReason.UserLogin });
    });
    expect(container.textContent).toBe('true');

    let resolveCheck!: (present: boolean) => void;
    hasAccessToken.mockReturnValueOnce(new Promise(resolve => { resolveCheck = resolve; }));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(hasAccessToken).toHaveBeenCalledTimes(3);
    await act(async () => {
      onSessionChanged({ status: AuthSessionStatus.Unauthenticated, reason: AuthSessionChangeReason.UserLogout });
      resolveCheck(true);
    });
    expect(container.textContent).toBe('false');
  } finally {
    await act(async () => { root.unmount(); });
    window.electron = previous;
    vi.unstubAllGlobals();
  }
  expect(offSession).toHaveBeenCalledOnce();
  expect(offQuota).toHaveBeenCalledOnce();
});
