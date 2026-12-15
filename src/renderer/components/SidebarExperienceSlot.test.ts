import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const useSidebarAdBannersMock = vi.hoisted(() => vi.fn());

vi.mock('./useSidebarAdBanners', () => ({
  useSidebarAdBanners: useSidebarAdBannersMock,
}));

import SidebarAdBanner from './SidebarAdBanner';
import type { ClientBanner } from './sidebarAdBannerState';
import SidebarExperienceSlot from './SidebarExperienceSlot';

const makeBanner = (id: number, overrides: Partial<ClientBanner> = {}): ClientBanner => ({
  id,
  activityDescription: `Banner ${id}`,
  linkUrl: `https://lobsterai.youdao.com/banner/${id}`,
  imageUrl: `https://nos.example.com/banner-${id}.png`,
  updatedAt: '2026-12-15T00:00:00',
  ...overrides,
});

describe('SidebarAdBanner and SidebarExperienceSlot markup', () => {
  beforeEach(() => {
    useSidebarAdBannersMock.mockReset();
  });

  test('reveals close button on hover and omits button role when linkUrl is empty', () => {
    const clickableHtml = renderToStaticMarkup(
      React.createElement(SidebarAdBanner, {
        banner: makeBanner(1),
        onDismiss: () => undefined,
      }),
    );
    expect(clickableHtml).toContain('role="button"');
    expect(clickableHtml).toContain('cursor-pointer');
    expect(clickableHtml).toContain('opacity-0 group-hover/banner:pointer-events-auto group-hover/banner:opacity-100');
    expect(clickableHtml).not.toContain('group-focus-within/banner');

    const displayOnlyHtml = renderToStaticMarkup(
      React.createElement(SidebarAdBanner, {
        banner: makeBanner(2, { linkUrl: '' }),
        onDismiss: () => undefined,
      }),
    );
    expect(displayOnlyHtml).not.toContain('role="button"');
    expect(displayOnlyHtml).toContain('cursor-default');
  });

  test('renders hover-only arrow buttons without pagination dots when multiple banners are active', () => {
    useSidebarAdBannersMock.mockReturnValue({
      banners: [makeBanner(1)],
      visibleBanners: [makeBanner(1)],
      loading: false,
      refresh: vi.fn(),
      dismissGroup: vi.fn(),
    });
    const singleHtml = renderToStaticMarkup(React.createElement(SidebarExperienceSlot, {}));
    expect(singleHtml).not.toContain('role="tablist"');
    expect(singleHtml).not.toContain('group-hover/card:opacity-100');

    const multi = [makeBanner(1), makeBanner(2), makeBanner(3)];
    useSidebarAdBannersMock.mockReturnValue({
      banners: multi,
      visibleBanners: multi,
      loading: false,
      refresh: vi.fn(),
      dismissGroup: vi.fn(),
    });
    const multiHtml = renderToStaticMarkup(React.createElement(SidebarExperienceSlot, {}));
    expect(multiHtml).not.toContain('role="tablist"');
    expect(multiHtml).toContain('group-hover/card:pointer-events-auto group-hover/card:opacity-100');
    expect(multiHtml).not.toContain('group-focus-within/card');
    expect(multiHtml).toContain('-left-2');
    expect(multiHtml).toContain('-right-2');
  });

  test('stacks carousel banners in one equal-height grid cell and stretches HTML slides', () => {
    const multi = [
      makeBanner(1, { contentType: 'html', htmlContent: '<div class="ad">Short</div>' }),
      makeBanner(2, { contentType: 'html', htmlContent: '<div class="ad">Taller<br/>Banner</div>' }),
    ];
    useSidebarAdBannersMock.mockReturnValue({
      banners: multi,
      visibleBanners: multi,
      loading: false,
      refresh: vi.fn(),
      dismissGroup: vi.fn(),
    });

    const multiHtml = renderToStaticMarkup(React.createElement(SidebarExperienceSlot, {}));
    expect(multiHtml).toContain('relative grid touch-pan-y');
    expect(multiHtml.match(/col-start-1 row-start-1 flex min-w-0 items-stretch/g)).toHaveLength(2);
    expect(multiHtml).toContain('z-10 opacity-100');
    expect(multiHtml).toContain('pointer-events-none invisible z-0 opacity-0');
    expect(multiHtml.match(/block h-full w-full/g)).toHaveLength(2);
    expect(multiHtml.match(/role="button" tabindex="0"/g)).toHaveLength(1);
    expect(multiHtml.match(/tabindex="-1"/g)).toHaveLength(1);
  });
});
