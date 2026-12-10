import { afterEach, describe, expect, test } from 'vitest';

import { i18nService } from '../services/i18n';
import {
  isSidebarFeatureBadgeUnseen,
  resolveRemoteControlTooltipKeys,
  shouldShowRemoteControlNewBadge,
  SidebarNewFeatureBadge,
} from './sidebarNewFeatureBadge';

afterEach(() => {
  i18nService.setLanguage('zh', { persist: false });
});

describe('sidebarNewFeatureBadge', () => {
  test('treats missing or older stored versions as unseen and matching version as dismissed', () => {
    expect(isSidebarFeatureBadgeUnseen(undefined, SidebarNewFeatureBadge.RemoteControlVersion)).toBe(true);
    expect(isSidebarFeatureBadgeUnseen(null, SidebarNewFeatureBadge.RemoteControlVersion)).toBe(true);
    expect(isSidebarFeatureBadgeUnseen('2026-01-01', SidebarNewFeatureBadge.RemoteControlVersion)).toBe(true);
    expect(
      isSidebarFeatureBadgeUnseen(
        SidebarNewFeatureBadge.RemoteControlVersion,
        SidebarNewFeatureBadge.RemoteControlVersion,
      ),
    ).toBe(false);
  });

  test('shows the remote control red dot only when the feature is enabled, login is allowed, and the badge is unseen', () => {
    expect(shouldShowRemoteControlNewBadge({
      featureEnabled: true,
      hideLogin: false,
      hasUnseenBadge: true,
    })).toBe(true);
    expect(shouldShowRemoteControlNewBadge({
      featureEnabled: true,
      hideLogin: undefined,
      hasUnseenBadge: true,
    })).toBe(true);
    expect(shouldShowRemoteControlNewBadge({
      featureEnabled: true,
      hideLogin: true,
      hasUnseenBadge: true,
    })).toBe(false);
    expect(shouldShowRemoteControlNewBadge({
      featureEnabled: false,
      hideLogin: false,
      hasUnseenBadge: true,
    })).toBe(false);
    expect(shouldShowRemoteControlNewBadge({
      featureEnabled: true,
      hideLogin: false,
      hasUnseenBadge: false,
    })).toBe(false);
  });

  test('resolves guide tooltip copy before dismissal and concise title after dismissal in zh and en', () => {
    const unseenKeys = resolveRemoteControlTooltipKeys(true);
    expect(unseenKeys).toEqual({
      titleKey: 'remoteTitle',
      hintKey: 'remoteDownloadGuideHint',
    });

    const dismissedKeys = resolveRemoteControlTooltipKeys(false);
    expect(dismissedKeys).toEqual({
      titleKey: 'remoteTitle',
      hintKey: null,
    });

    i18nService.setLanguage('zh', { persist: false });
    expect(i18nService.t(unseenKeys.titleKey)).not.toBe(unseenKeys.titleKey);
    expect(i18nService.t(unseenKeys.hintKey!)).not.toBe(unseenKeys.hintKey);

    i18nService.setLanguage('en', { persist: false });
    expect(i18nService.t(unseenKeys.titleKey)).not.toBe(unseenKeys.titleKey);
    expect(i18nService.t(unseenKeys.hintKey!)).not.toBe(unseenKeys.hintKey);
  });
});
