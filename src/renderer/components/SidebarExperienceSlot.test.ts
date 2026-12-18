import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const useSidebarAdBannersMock = vi.hoisted(() => vi.fn());

vi.mock('./useSidebarAdBanners', () => ({
  useSidebarAdBanners: useSidebarAdBannersMock,
}));

import { i18nService } from '../services/i18n';
import SidebarAdBanner from './SidebarAdBanner';
import type { ClientBanner } from './sidebarAdBannerState';
import { SidebarCarouselDirection } from './sidebarExperienceCarouselState';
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

  test('renders adaptive borderless in-card close button and omits button role when linkUrl is empty', () => {
    const imageHtml = renderToStaticMarkup(
      React.createElement(SidebarAdBanner, {
        banner: makeBanner(1),
        enterDirection: SidebarCarouselDirection.Next,
        onDismiss: () => undefined,
      }),
    );
    expect(imageHtml).toContain('role="button"');
    expect(imageHtml).toContain('cursor-pointer');
    expect(imageHtml).toContain('hover:-translate-y-px');
    expect(imageHtml).not.toContain('hover:opacity-95');
    expect(imageHtml).toContain('right-2 top-2');
    expect(imageHtml).toContain('bg-black/35 text-white/90 backdrop-blur-md');
    expect(imageHtml).toContain('group-hover/card:pointer-events-auto group-hover/card:opacity-100');
    expect(imageHtml).toContain('group-hover/banner:pointer-events-auto group-hover/banner:opacity-100');
    expect(imageHtml).toContain('group-has-[:focus-visible]/card:opacity-100');
    expect(imageHtml).not.toContain('group-focus-within/banner');
    expect(imageHtml).toContain('sidebar-carousel-enter-next');

    const htmlBannerMarkup = renderToStaticMarkup(
      React.createElement(SidebarAdBanner, {
        banner: makeBanner(2, {
          linkUrl: '',
          contentType: 'html',
          htmlContent: '<div>Ad</div>',
        }),
        enterDirection: SidebarCarouselDirection.Previous,
        hidden: true,
        onDismiss: () => undefined,
      }),
    );
    expect(htmlBannerMarkup).not.toContain('role="button"');
    expect(htmlBannerMarkup).toContain('cursor-default');
    expect(htmlBannerMarkup).toContain('bg-foreground/[0.05] text-foreground/45 backdrop-blur-sm');
    expect(htmlBannerMarkup).not.toContain('sidebar-carousel-enter-prev');
  });

  test('renders bottom pagination rail with hover arrows for multiple banners and counter above 5', () => {
    const prevLabel = i18nService.t('sidebarCarouselPrevious');
    const nextLabel = i18nService.t('sidebarCarouselNext');
    const closeLabel = i18nService.t('close');
    const closeAllLabel = i18nService.t('sidebarCarouselCloseAll');

    useSidebarAdBannersMock.mockReturnValue({
      banners: [makeBanner(1)],
      visibleBanners: [makeBanner(1)],
      loading: false,
      refresh: vi.fn(),
      dismissGroup: vi.fn(),
    });
    const singleHtml = renderToStaticMarkup(React.createElement(SidebarExperienceSlot, {}));
    expect(singleHtml).not.toContain(`aria-label="${prevLabel}"`);
    expect(singleHtml).not.toContain(`aria-label="${nextLabel}"`);
    expect(singleHtml).not.toContain('sidebar-carousel-progress-fill');
    expect(singleHtml).toContain('pb-2');
    expect(singleHtml).toContain(`aria-label="${closeLabel}"`);
    expect(singleHtml).toContain(`title="${closeLabel}"`);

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
    expect(multiHtml).not.toContain('-left-2');
    expect(multiHtml).not.toContain('-right-2');
    expect(multiHtml).not.toContain('group-focus-within/card');
    expect(multiHtml).toContain('pb-1');
    expect(multiHtml).toContain(`aria-label="${prevLabel}"`);
    expect(multiHtml).toContain(`aria-label="${nextLabel}"`);
    expect(multiHtml).toContain(`aria-label="${closeAllLabel}"`);
    expect(multiHtml).toContain('group-has-[:focus-visible]/card:opacity-100');
    expect(multiHtml.match(/sidebar-carousel-progress-fill/g)).toHaveLength(1);
    expect(multiHtml.match(/aria-current="true"/g)).toHaveLength(1);
    expect(multiHtml).toContain(i18nService.t('sidebarCarouselGoTo').replace('{index}', '2'));
    expect(multiHtml).toContain(i18nService.t('sidebarCarouselGoTo').replace('{index}', '3'));

    const many = [1, 2, 3, 4, 5, 6].map(id => makeBanner(id));
    useSidebarAdBannersMock.mockReturnValue({
      banners: many,
      visibleBanners: many,
      loading: false,
      refresh: vi.fn(),
      dismissGroup: vi.fn(),
    });
    const manyHtml = renderToStaticMarkup(React.createElement(SidebarExperienceSlot, {}));
    expect(manyHtml).not.toContain('sidebar-carousel-progress-fill');
    expect(manyHtml).toContain('1 / 6');
    expect(manyHtml).toContain(`aria-label="${prevLabel}"`);
    expect(manyHtml).toContain(`aria-label="${nextLabel}"`);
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
