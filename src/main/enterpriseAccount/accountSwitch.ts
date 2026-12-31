import { resolveAccountOwnerUserId } from '../../shared/auth/accountOwner';
import { AuthSubscriptionStatus } from '../../shared/auth/constants';
import { EnterpriseAccountMode } from '../../shared/enterpriseAccount/constants';
import type { AccountSwitchRequest, AccountSwitchSession, AccountSwitchTicket } from '../../shared/enterpriseAccount/types';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import { type EnterpriseAccountIdentitiesApiDeps, normalizeEnterpriseAccountContext, readAccountMode } from './context';

// Confirm a particular turn, never just a conversation that may have moved on.
export function readSwitchSessions(
  ids: string[],
  store: CoworkStore,
  owner: RemoteOwner | null,
): AccountSwitchSession[] | null {
  const sessions: AccountSwitchSession[] = [];
  try {
    for (const sessionId of ids) {
      store.remote.assertActor(sessionId, owner);
      const runId = store.remote.run(sessionId)?.runId;
      const target = runId ? { runId } : { userMessageId: store.getLatestUserMessage(sessionId)?.id };
      if (!target.runId && !target.userMessageId) return null;
      sessions.push({ sessionId, target });
    }
    return sessions;
  } catch {
    console.warn('[EnterpriseAccount] Cannot verify running task ownership');
    return null;
  }
}

const validDestination = (id: number | null) => id === null || (Number.isSafeInteger(id) && id > 0);

// Authorize before interrupting any task. An older server cannot issue a ticket.
export async function requestAccountSwitch(
  enterpriseId: number | null,
  deps: EnterpriseAccountIdentitiesApiDeps,
): Promise<AccountSwitchTicket> {
  if (!validDestination(enterpriseId)) {
    return { success: false };
  }
  try {
    const response = await deps.fetchWithAuth(deps.getServerBaseUrl() + '/api/enterprise/identity/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(enterpriseId === null
        ? { accountMode: EnterpriseAccountMode.Personal }
        : { accountMode: EnterpriseAccountMode.Enterprise, enterpriseId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      console.warn('[EnterpriseAccount] Switch authorization returned HTTP', response.status);
      return { success: false, unavailable: response.status === 404 || response.status === 405 };
    }
    const body = await response.json() as { code?: number; data?: { authCode?: unknown } };
    const code = body?.data?.authCode;
    if (body?.code === 0 && typeof code === 'string' && code.trim() && deps.isRequestCurrent?.() !== false) {
      return { success: true, code };
    }
  } catch {
    console.warn('[EnterpriseAccount] Switch authorization failed');
  }
  return { success: false };
}

// Validate a direct switch before the existing login exchange persists any credentials.
export function matchesSwitchTarget(
  request: AccountSwitchRequest,
  previous: Record<string, unknown> | null,
  payload: {
    accessToken: string; refreshToken: string;
    user: Record<string, unknown>; quota: Record<string, unknown>;
  },
): boolean {
  if (typeof payload.accessToken !== 'string' || !payload.accessToken.trim()
      || typeof payload.refreshToken !== 'string' || !payload.refreshToken.trim()
      || !payload.user || !resolveAccountOwnerUserId(payload.user)
      || !payload.quota || typeof payload.quota !== 'object' || Array.isArray(payload.quota)) return false;
  if (request.browser === true) return true;
  if (request.browser !== false || !validDestination(request.enterpriseId)) return false;
  const userId = resolveAccountOwnerUserId(previous);
  if (!userId || userId !== resolveAccountOwnerUserId(payload.user)) return false;
  const expected = request.enterpriseId === null ? EnterpriseAccountMode.Personal : EnterpriseAccountMode.Enterprise;
  if (readAccountMode(payload) !== expected) return false;
  const data: Record<string, unknown> = payload;
  for (const part of [payload.user, payload.quota, data]) {
    if (part.accountMode != null && readAccountMode(part) !== expected) return false;
    if (part.enterpriseId != null && Number(part.enterpriseId) !== request.enterpriseId) return false;
  }
  if (request.enterpriseId === null) {
    return data.enterpriseContext == null && data.accountContext == null
      && !normalizeEnterpriseAccountContext({ ...payload, accountMode: undefined })
      && payload.quota.subscriptionStatus !== AuthSubscriptionStatus.Enterprise;
  }
  return normalizeEnterpriseAccountContext(payload)?.enterpriseId === request.enterpriseId;
}
