import type { WebContents } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { LogReporterStoreKey } from '../../../shared/analytics/constants';
import { ClientBannerPlacement } from '../../../shared/clientBanner/constants';
import { DesktopCompanionSurface } from '../../../shared/desktopCompanion/constants';
import { DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY } from '../../../shared/dshEngine/sessionExtensions';
import {
  bannerDismissKey,
  bannerPreferencePrefix,
  bannerScheduleKey,
  RendererPreferenceKey,
  RendererPreferencePrefix,
  StoreIpc,
} from '../../../shared/store/constants';
import { AccountStoreKey } from '../../accountIdentity';
import { registerStoreHandlers } from './handlers';

const DEV_URL = 'http://127.0.0.1:5175';
const PACKAGED_URL = 'file:///Applications/Test%20App.app/Contents/Resources/app.asar/dist/index.html';
const denied = 'Store key unavailable';

function contents(url: string): WebContents {
  return { isDestroyed: vi.fn(() => false), mainFrame: { url } } as unknown as WebContents;
}

function setup(mainPageUrl = DEV_URL) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const store = { get: vi.fn(), set: vi.fn(), remove: vi.fn() };
  const main = contents(new URL('?lang=en#home', mainPageUrl).href);
  const getMainContents = vi.fn<() => WebContents | undefined>(() => main);
  const getOwnerAccountKey = vi.fn<() => string | null>(() => 'personal:123');
  const companions = new Map<WebContents, DesktopCompanionSurface>();
  registerStoreHandlers({
    ipcMain: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (...args: unknown[]) => unknown);
      },
    },
    mainPageUrl,
    getMainContents,
    getOwnerAccountKey,
    getCompanionSurface: sender => companions.get(sender),
    ...store,
  });
  const invoke = async (
    action: StoreIpc, key: unknown, sender = main, senderFrame: WebContents['mainFrame'] | null = sender.mainFrame,
  ) => handlers.get(action)!({ sender, senderFrame }, key, 456);
  return { store, invoke, main, getMainContents, getOwnerAccountKey, companions };
}

describe('renderer preferences bridge', () => {
  test.each(Object.values(StoreIpc))('rejects non-preferences before %s', async action => {
    const { store, invoke } = setup();
    for (const key of [
      ...Object.values(AccountStoreKey), [AccountStoreKey.Tokens], null, 'github_copilot_github_token',
      'engine.migration.v2.completed', 'cowork.agent_engine', '__proto__', 'preference', 'app_config.extra',
    ]) {
      await expect(invoke(action, key)).rejects.toThrow(denied);
    }
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  test('preserves desktop settings and allows deletion only for resettable keys', async () => {
    const { store, invoke } = setup();
    store.get.mockReturnValue(123);
    for (const key of [
      ...Object.values(RendererPreferenceKey), LogReporterStoreKey.AppConfig,
      LogReporterStoreKey.InstallationUuid, DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
    ]) {
      await expect(invoke(StoreIpc.Get, key)).resolves.toBe(123);
      await invoke(StoreIpc.Set, key);
      expect(store.set).toHaveBeenLastCalledWith(key, 456);
      if (key === RendererPreferenceKey.UpdateCardCollapsedVersion) {
        await invoke(StoreIpc.Remove, key);
        expect(store.remove).toHaveBeenCalledWith(key);
      } else {
        await expect(invoke(StoreIpc.Remove, key)).rejects.toThrow(denied);
      }
    }
  });

  test.each([RendererPreferencePrefix.LowCredit, RendererPreferencePrefix.PurchaseGuide])(
    'checks the current account for each %s access', async prefix => {
      const { getOwnerAccountKey, invoke } = setup();
      const key = prefix + 'personal:123';
      await invoke(StoreIpc.Get, key);
      await invoke(StoreIpc.Set, key);
      await expect(invoke(StoreIpc.Remove, key)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Get, key + '.extra')).rejects.toThrow(denied);
      getOwnerAccountKey.mockReturnValue('enterprise:123:456');
      await expect(invoke(StoreIpc.Get, key)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Set, key)).rejects.toThrow(denied);
      await invoke(StoreIpc.Set, prefix + 'enterprise:123:456');
      getOwnerAccountKey.mockReturnValue(null);
      await expect(invoke(StoreIpc.Get, prefix)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Get, key)).rejects.toThrow(denied);
    },
  );

  test('allows only valid activity codes and revisions', async () => {
    const { invoke } = setup();
    const prefix = RendererPreferencePrefix.DailyCheckIn;
    await invoke(StoreIpc.Get, prefix + 'daily-check_in.12');
    await invoke(StoreIpc.Set, prefix + 'daily-check_in.12');
    for (const suffix of ['', 'trial', 'foo.bar.4', '../.4', 'trial.not-a-number']) {
      await expect(invoke(StoreIpc.Set, prefix + suffix)).rejects.toThrow(denied);
    }
  });

  test.each(Object.values(ClientBannerPlacement))('restricts banner preferences for %s', async placement => {
    const { invoke } = setup();
    for (const key of [bannerDismissKey(placement), bannerScheduleKey(placement)]) {
      await invoke(StoreIpc.Get, key);
      await invoke(StoreIpc.Set, key);
    }
    await invoke(StoreIpc.Remove, bannerScheduleKey(placement));
    await expect(invoke(StoreIpc.Remove, bannerDismissKey(placement))).rejects.toThrow(denied);
    const prefix = bannerPreferencePrefix(placement);
    for (const key of [prefix + 'empty', prefix + '42:2026-07-02T10:00:00.121Z.43:v1']) {
      await invoke(StoreIpc.Get, key);
      await expect(invoke(StoreIpc.Set, key)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Remove, key)).rejects.toThrow(denied);
    }
    for (const key of [prefix + 'other', bannerDismissKey('unknown'), bannerScheduleKey('unknown')]) {
      await expect(invoke(StoreIpc.Get, key)).rejects.toThrow(denied);
    }
  });

  test.each(Object.values(StoreIpc))('requires a live main document and top-level frame on %s', async action => {
    const { store, invoke, main, getMainContents } = setup();
    const key = RendererPreferenceKey.UpdateCardCollapsedVersion;
    const url = main.mainFrame.url;
    await expect(invoke(action, key, contents(url))).rejects.toThrow(denied);
    await expect(invoke(action, key, main, contents(url).mainFrame)).rejects.toThrow(denied);
    await expect(invoke(action, key, main, null)).rejects.toThrow(denied);
    for (const page of ['https://example.org', new URL('artifact-surface.html', url).href]) {
      const navigated = contents(page);
      getMainContents.mockReturnValue(navigated);
      await expect(invoke(action, key, navigated)).rejects.toThrow(denied);
    }
    getMainContents.mockReturnValue(contents(url));
    await expect(invoke(action, key)).rejects.toThrow(denied);
    getMainContents.mockReturnValue(main);
    vi.mocked(main.isDestroyed).mockReturnValue(true);
    await expect(invoke(action, key)).rejects.toThrow(denied);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  test.each([DEV_URL, PACKAGED_URL])('limits companion access to bootstrap reads under %s', async url => {
    const { invoke, companions } = setup(url);
    const config = LogReporterStoreKey.AppConfig;
    await invoke(StoreIpc.Set, config);
    const composer = contents(new URL('companion-composer.html?surface=panel', url).href);
    await expect(invoke(StoreIpc.Get, config, composer)).rejects.toThrow(denied);
    companions.set(composer, DesktopCompanionSurface.Panel);
    await invoke(StoreIpc.Get, config, composer);
    await invoke(StoreIpc.Get, RendererPreferenceKey.AgentPresetSettings, composer);
    await invoke(StoreIpc.Get, LogReporterStoreKey.InstallationUuid, composer);
    await expect(invoke(StoreIpc.Get, RendererPreferenceKey.ProvidersExportKey, composer)).rejects.toThrow(denied);
    await expect(invoke(StoreIpc.Set, config, composer)).rejects.toThrow(denied);
    await expect(invoke(StoreIpc.Remove, RendererPreferenceKey.UpdateCardCollapsedVersion, composer)).rejects.toThrow(denied);
    const tools = contents(new URL('desktop-companion.html?surface=selection', url).href);
    companions.set(tools, DesktopCompanionSurface.Panel);
    await expect(invoke(StoreIpc.Get, config, tools)).rejects.toThrow(denied);
    for (const surface of [DesktopCompanionSurface.Selection, DesktopCompanionSurface.LanguageTools]) {
      companions.set(tools, surface);
      await invoke(StoreIpc.Get, config, tools);
      await expect(invoke(StoreIpc.Get, RendererPreferenceKey.AgentPresetSettings, tools)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Set, config, tools)).rejects.toThrow(denied);
      await expect(invoke(StoreIpc.Get, config, tools, contents(tools.mainFrame.url).mainFrame)).rejects.toThrow(denied);
    }
    companions.set(tools, DesktopCompanionSurface.Mascot);
    await expect(invoke(StoreIpc.Get, config, tools)).rejects.toThrow(denied);
  });
});
