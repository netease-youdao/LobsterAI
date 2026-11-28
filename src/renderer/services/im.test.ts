import { afterEach, describe, expect, test, vi } from 'vitest';

const { auth, dispatch } = vi.hoisted(() => ({
  auth: { ownerAccountKey: 'a', accountGeneration: 1 },
  dispatch: vi.fn(),
}));

vi.mock('../store', () => ({ store: { dispatch, getState: () => ({ auth }) } }));
vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./logReporter', () => ({ LogReporterAction: {}, reportYdAnalyzer: vi.fn() }));

import { imService } from './im';

function stubIM(methods: Record<string, unknown>) {
  vi.stubGlobal('window', { electron: { im: methods }, dispatchEvent: vi.fn() });
}

afterEach(() => {
  dispatch.mockClear();
  auth.accountGeneration = 1;
  vi.unstubAllGlobals();
});

describe('IM account-scoped instance writes', () => {
  test.each(['DingTalk', 'Nim', 'QQ', 'Feishu', 'Email', 'Wecom', 'Telegram', 'Discord', 'Popo'] as const)(
    'drops old %s instance and configuration acknowledgements after returning to the same account',
    async (platform) => {
      const add = `add${platform}Instance` as const;
      const set = `set${platform}InstanceConfig` as const;
      const persist = `persist${platform}InstanceConfig` as const;
      const instance = { instanceId: 'old-id', instanceName: 'Previous account instance' };
      stubIM({
        [add]: vi.fn().mockResolvedValue({ success: true, instance }),
        [set]: vi.fn().mockResolvedValue({ success: true }),
      });
      const added = imService[add](instance.instanceName);
      const saved = imService[persist](instance.instanceId, { enabled: true });
      auth.accountGeneration += 2;
      expect(await added).toBeNull();
      expect(await saved).toBe(false);
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  test('applies successful replies while the account is current', async () => {
    const instance = { instanceId: 'current-id', instanceName: 'Current instance' };
    stubIM({
      addPopoInstance: vi.fn().mockResolvedValue({ success: true, instance }),
      setPopoInstanceConfig: vi.fn().mockResolvedValue({ success: true }),
    });
    expect(await imService.addPopoInstance(instance.instanceName)).toEqual(instance);
    expect(await imService.persistPopoInstanceConfig(instance.instanceId, { enabled: true })).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  test('suppresses a WeCom error if the account changes during the recovery reload', async () => {
    const getConfig = vi.fn().mockResolvedValue({ success: true, config: {} });
    stubIM({ setWecomInstanceConfig: vi.fn().mockRejectedValue(new Error('Private error')), getConfig });
    const saved = imService.persistWecomInstanceConfig('old-id', { enabled: true });
    await Promise.resolve();
    expect(getConfig).toHaveBeenCalledOnce();
    dispatch.mockClear();
    auth.accountGeneration++;
    expect(await saved).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });
});
