import { describe, expect, test } from 'vitest';

import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../shared/featureFlags';
import { SettingsTabId } from '../components/settings/settingsTabs';
import { MainView } from '../types/navigation';
import { describeAppDeepLinkTarget, isAppDeepLink, parseAppDeepLink, RemoteControlDeepLink } from './appDeepLink';

describe('app deep links', () => {
  test('parses settings tabs and main views', () => {
    expect(parseAppDeepLink('lobsterai://settings/im')).toEqual({ kind: 'settings', tab: SettingsTabId.Im });
    expect(parseAppDeepLink('lobsterai://settings/email')).toEqual({ kind: 'settings', tab: SettingsTabId.Email });
    expect(parseAppDeepLink('lobsterai://settings/dataPrivacy')).toEqual({
      kind: 'settings',
      tab: SettingsTabId.DataPrivacy,
    });
    expect(parseAppDeepLink(' lobsterai://settings/desktopCompanion/ ')).toEqual({
      kind: 'settings',
      tab: SettingsTabId.DesktopCompanion,
    });
    expect(parseAppDeepLink('lobsterai://view/scheduledTasks')).toEqual({ kind: 'view', view: 'scheduledTasks' });
    expect(parseAppDeepLink('lobsterai://view/skills')).toEqual({ kind: 'view', view: 'skills' });
  });

  test('respects the release flag for phone connection and device settings links', () => {
    expect(parseAppDeepLink('lobsterai://settings/remoteControl')).toEqual(
      ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? { kind: RemoteControlDeepLink } : null,
    );
    expect(parseAppDeepLink('lobsterai://settings/remoteDevices')).toEqual(
      ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? { kind: 'settings', tab: SettingsTabId.RemoteDevices } : null,
    );
  });

  test('normalizes retired settings tabs to general while keeping email active', () => {
    expect(parseAppDeepLink('lobsterai://settings/email')).toEqual({ kind: 'settings', tab: 'email' });
    expect(parseAppDeepLink('lobsterai://settings/coworkAgentEngine')).toEqual({
      kind: 'settings',
      tab: 'general',
    });
    expect(parseAppDeepLink('lobsterai://settings/coworkDreaming')).toEqual({
      kind: 'settings',
      tab: 'general',
    });
  });

  test('rejects web urls, auth callbacks and unknown targets', () => {
    expect(parseAppDeepLink('https://lobsterai.youdao.com/#/pricing')).toBeNull();
    expect(parseAppDeepLink('lobsterai://auth/callback?code=abc')).toBeNull();
    expect(parseAppDeepLink('lobsterai://settings/billing')).toBeNull();
    expect(parseAppDeepLink('lobsterai://view/unknown')).toBeNull();
    expect(parseAppDeepLink('lobsterai://settings/im?x=1')).toBeNull();
  });

  test('names a destination the way the app labels it', () => {
    const translate = (key: string) => `<${key}>`;
    expect(describeAppDeepLinkTarget({ kind: 'view', view: MainView.Experts }, translate)).toBe('<expertPlaza>');
    expect(describeAppDeepLinkTarget({ kind: 'view', view: MainView.Connectors }, translate)).toBe('<connectors>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.DesktopCompanion }, translate))
      .toBe('<settings> · <desktopCompanionTitle>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.Email }, translate))
      .toBe('<settings> · <emailTab>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.DataPrivacy }, translate))
      .toBe('<settings> · <dataPrivacyTab>');
  });

  test('every main view a link can open has a name', () => {
    const translate = (key: string) => key;
    for (const view of Object.values(MainView)) {
      expect(describeAppDeepLinkTarget({ kind: 'view', view }, translate)).toMatch(/^[A-Za-z]+$/);
    }
  });

  test('recognises the scheme so unknown in-app links are never opened externally', () => {
    expect(isAppDeepLink('lobsterai://view/future')).toBe(true);
    expect(isAppDeepLink('LobsterAI://settings/im')).toBe(true);
    expect(isAppDeepLink('https://example.com')).toBe(false);
  });
});
