import { describe, expect, test, vi } from 'vitest';

import { EnterpriseAccountMode, EnterpriseMemberRole } from '../../shared/enterpriseAccount/constants';
import type { CoworkStore } from '../coworkStore';
import { matchesSwitchTarget, readSwitchSessions, requestAccountSwitch } from './accountSwitch';

const getServerBaseUrl = () => 'https://example.test';
const ticket = { code: 0, data: { authCode: 'single-use' } };

describe('desktop switch authorization', () => {
  test.each([null, 8])('requests only the selected identity (%s)', async id => {
    const fetchWithAuth = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(ticket));
    const result = await requestAccountSwitch(id, { getServerBaseUrl, fetchWithAuth });
    const [url, init] = fetchWithAuth.mock.calls[0];
    expect(url).toBe(getServerBaseUrl() + '/api/enterprise/identity/switch');
    expect(JSON.parse(String(init?.body))).toEqual(id === null
      ? { accountMode: EnterpriseAccountMode.Personal }
      : { accountMode: EnterpriseAccountMode.Enterprise, enterpriseId: id });
    expect(result).toEqual({ success: true, code: ticket.data.authCode });
  });

  test('fails closed for invalid ids, old servers and stale accounts', async () => {
    const fetchWithAuth = vi.fn(async () => Response.json(ticket));
    const deps = { getServerBaseUrl, fetchWithAuth };
    expect((await requestAccountSwitch(-1, deps)).success).toBe(false);
    expect(fetchWithAuth).not.toHaveBeenCalled();
    fetchWithAuth.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await requestAccountSwitch(null, deps)).toEqual({ success: false, unavailable: true });
    expect((await requestAccountSwitch(8, { ...deps, isRequestCurrent: () => false })).success).toBe(false);
  });

  test('refuses a destination membership error even with a code in the payload', async () => {
    const fetchWithAuth = async () => Response.json({ ...ticket, code: 41602 });
    expect(await requestAccountSwitch(8, { getServerBaseUrl, fetchWithAuth })).toEqual({ success: false });
  });

  test('takes only verified run or message references from the active store', () => {
    const assertActor = vi.fn();
    const getLatestUserMessage = vi.fn((id: string) => id === 'b' ? { id: 'msg' } : null);
    const store = {
      remote: { assertActor, run: (id: string) => id === 'a' ? { runId: 'run' } : null }, getLatestUserMessage,
    } as unknown as CoworkStore;
    expect(readSwitchSessions(['a', 'b'], store, null)).toEqual([
      { sessionId: 'a', target: { runId: 'run' } },
      { sessionId: 'b', target: { userMessageId: 'msg' } },
    ]);
    expect(getLatestUserMessage).toHaveBeenCalledTimes(1);
    expect(readSwitchSessions(['missing'], store, null)).toBeNull();
    assertActor.mockImplementationOnce(() => { throw new Error('Not owner'); });
    expect(readSwitchSessions(['a'], store, null)).toBeNull();
  });

  test('checks owner, membership context and quota before replacing credentials', () => {
    const previous = { userId: '7' };
    const target = { browser: false, enterpriseId: 8 } as const;
    const credentials = { accessToken: 'access', refreshToken: 'refresh' };
    const payload = {
      ...credentials,
      user: { id: 7, accountMode: EnterpriseAccountMode.Enterprise },
      enterpriseContext: {
        enterpriseId: 8, memberId: 21, enterpriseName: 'A', role: EnterpriseMemberRole.Member,
        accountMode: EnterpriseAccountMode.Enterprise,
      },
      quota: { enterpriseId: 8 },
    };
    expect(matchesSwitchTarget(target, previous, payload)).toBe(true);
    expect(matchesSwitchTarget(target, previous, { ...payload, accessToken: '' })).toBe(false);
    expect(matchesSwitchTarget(target, previous, { ...payload, user: { id: 7, enterpriseId: 9 } })).toBe(false);
    expect(matchesSwitchTarget(target, previous, { ...payload, quota: { accountMode: 'personal' } })).toBe(false);
    const inconsistent = { ...payload, accountMode: 'personal', quota: {}, user: { id: 7 } };
    expect(matchesSwitchTarget({ ...target, enterpriseId: null }, previous, inconsistent)).toBe(false);
    expect(matchesSwitchTarget(target, { id: 6 }, payload)).toBe(false);
    expect(matchesSwitchTarget({ ...target, enterpriseId: 10 }, previous, payload)).toBe(false);
    expect(matchesSwitchTarget(target, previous, { ...payload, quota: { enterpriseId: 9 } })).toBe(false);
    expect(matchesSwitchTarget({ ...target, enterpriseId: null }, previous, payload)).toBe(false);
    expect(matchesSwitchTarget({ ...target, enterpriseId: null }, previous, {
      ...credentials, user: { id: 7, accountMode: EnterpriseAccountMode.Personal }, quota: {},
    })).toBe(true);
  });
});
