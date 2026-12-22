import { beforeEach, describe, expect, test, vi } from 'vitest';

const openAppDeepLinkMock = vi.hoisted(() => vi.fn());
const openExternalMock = vi.hoisted(() => vi.fn());
const logDiagnosticMock = vi.hoisted(() => vi.fn());

vi.mock('../services/appDeepLink', async () => {
  const actual = await vi.importActual<typeof import('../services/appDeepLink')>('../services/appDeepLink');
  return {
    ...actual,
    openAppDeepLink: openAppDeepLinkMock,
  };
});

vi.mock('./sidebarExperienceDiagnostics', () => ({
  logSidebarExperienceDiagnostic: logDiagnosticMock,
}));

import { openClientBannerLink } from './clientBannerLink';
import type { ClientBanner } from './sidebarAdBannerState';

const makeBanner = (linkUrl: string): ClientBanner => ({
  id: 1,
  activityDescription: 'Test banner',
  linkUrl,
  imageUrl: 'https://nos.example.com/banner.png',
});

describe('openClientBannerLink', () => {
  beforeEach(() => {
    openAppDeepLinkMock.mockReset();
    openExternalMock.mockReset();
    logDiagnosticMock.mockReset();
    (globalThis as unknown as { window: unknown }).window = {
      electron: {
        shell: {
          openExternal: openExternalMock,
        },
      },
    };
  });

  test('does nothing when linkUrl is blank', async () => {
    await openClientBannerLink(makeBanner(''));
    await openClientBannerLink(makeBanner('   '));

    expect(openAppDeepLinkMock).not.toHaveBeenCalled();
    expect(openExternalMock).not.toHaveBeenCalled();
    expect(logDiagnosticMock).not.toHaveBeenCalled();
  });

  test('routes lobsterai:// links inside the app without calling openExternal', async () => {
    openAppDeepLinkMock.mockReturnValue(true);

    await openClientBannerLink(makeBanner('lobsterai://view/cowork'));

    expect(openAppDeepLinkMock).toHaveBeenCalledWith('lobsterai://view/cowork');
    expect(openExternalMock).not.toHaveBeenCalled();
  });

  test('passes prefillPrompt to openAppDeepLink for cowork banners', async () => {
    openAppDeepLinkMock.mockReturnValue(true);

    await openClientBannerLink({
      ...makeBanner('lobsterai://view/cowork?model=kimi-k3.2-flash'),
      prefillPrompt: '  请给我写一封 2026 年的信  ',
    });

    expect(openAppDeepLinkMock).toHaveBeenCalledWith(
      'lobsterai://view/cowork?model=kimi-k3.2-flash',
      { prefillPrompt: '请给我写一封 2026 年的信' },
    );
    expect(openExternalMock).not.toHaveBeenCalled();
  });

  test('opens web URLs externally', async () => {
    await openClientBannerLink(makeBanner('https://example.com/promo'));

    expect(openExternalMock).toHaveBeenCalledWith('https://example.com/promo');
    expect(openAppDeepLinkMock).not.toHaveBeenCalled();
  });
});
