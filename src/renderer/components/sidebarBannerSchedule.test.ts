import { beforeEach, describe, expect, test, vi } from 'vitest';

const storeMock = vi.hoisted(() => ({
  getItem: vi.fn(),
  removeItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('../services/store', () => ({
  localStore: storeMock,
}));

import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../shared/featureFlags';
import { type ClientBanner, isHtmlSidebarBanner } from './sidebarAdBannerState';
import {
  createCachedBannerSchedule,
  expireCachedBannerSchedule,
  getActiveCachedBanners,
  getNextBannerScheduleEventDelay,
  getSidebarBannerScheduleCacheKey,
  GUEST_BANNER_AUDIENCE_KEY,
  readCachedBannerSchedule,
  saveCachedBannerSchedule,
  SIDEBAR_BANNER_SCHEDULE_CACHE_MAX_AGE_MS,
} from './sidebarBannerSchedule';

const SERVER_TIME = '2026-08-27T04:00:00Z';
const SERVER_TIME_MS = Date.parse(SERVER_TIME);
const CLIENT_VERSION = '2026.8.26';

const banner = (
  onlineAt = '2026-08-27T03:00:00',
  offlineAt = '2026-08-27T04:05:00',
): ClientBanner => ({
  id: 42,
  activityDescription: 'Banner 42',
  linkUrl: 'https://lobsterai.youdao.com/banner/42',
  imageUrl: 'https://nos.example.com/banner-42.png',
  onlineAt,
  offlineAt,
  updatedAt: '2026-08-27T03:30:00',
});

describe('sidebar banner schedule', () => {
  beforeEach(() => {
    storeMock.getItem.mockReset();
    storeMock.removeItem.mockReset();
    storeMock.setItem.mockReset();
    storeMock.removeItem.mockResolvedValue(undefined);
    storeMock.setItem.mockResolvedValue(undefined);
  });

  test('keeps HTML banners without a fallback image and drops banners with no renderable content', () => {
    const htmlOnly: ClientBanner = {
      ...banner(),
      id: 43,
      imageUrl: '',
      contentType: 'html',
      htmlContent: '<div style="color: var(--lobster-primary)">Sale</div>',
    };
    const emptyHtml: ClientBanner = {
      ...banner(),
      id: 44,
      imageUrl: '',
      contentType: 'html',
      htmlContent: '  ',
    };
    const htmlWithFallback: ClientBanner = {
      ...banner(),
      id: 45,
      contentType: 'html',
      htmlContent: '',
    };
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [htmlOnly, emptyHtml, htmlWithFallback],
    }, 1000)!;

    expect(schedule.banners.map(item => item.id)).toEqual([43, 45]);
    expect(isHtmlSidebarBanner(schedule.banners[0])).toBe(true);
    expect(isHtmlSidebarBanner(schedule.banners[1])).toBe(false);
  });

  test('keeps display-only banners with empty or missing linkUrl and rejects non-string links', () => {
    const emptyLink = { ...banner(), id: 46, linkUrl: '   ' };
    const missingLink = { ...banner(), id: 47, linkUrl: undefined as unknown as string };
    const invalidLink = { ...banner(), id: 48, linkUrl: 123 as unknown as string };
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [emptyLink, missingLink, invalidLink],
    }, 1000)!;

    expect(schedule.banners.map(item => ({ id: item.id, linkUrl: item.linkUrl }))).toEqual([
      { id: 46, linkUrl: '' },
      { id: 47, linkUrl: '' },
    ]);
    expect(getActiveCachedBanners(schedule, 1000).map(item => item.id)).toEqual([46, 47]);
  });

  test('preserves trimmed prefillPrompt and ignores malformed prefillPrompt values', () => {
    const withPrompt: ClientBanner = {
      ...banner(),
      id: 49,
      linkUrl: 'lobsterai://view/cowork?model=kimi-k3.2-flash',
      prefillPrompt: '  写一封属于 2026 年的信  ',
    };
    const withBlankPrompt: ClientBanner = {
      ...banner(),
      id: 50,
      linkUrl: 'lobsterai://view/cowork',
      prefillPrompt: '   ',
    };
    const withMalformedPrompt = {
      ...banner(),
      id: 51,
      linkUrl: 'lobsterai://view/cowork',
      prefillPrompt: 123 as unknown as string,
    };
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [withPrompt, withBlankPrompt, withMalformedPrompt],
    }, 1000)!;

    expect(schedule.banners.map(item => ({ id: item.id, prefillPrompt: item.prefillPrompt }))).toEqual([
      { id: 49, prefillPrompt: '写一封属于 2026 年的信' },
      { id: 50, prefillPrompt: null },
      { id: 51, prefillPrompt: undefined },
    ]);
  });

  test('respects the remote feature flag for active and cached promotions', () => {
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [
        { ...banner(), linkUrl: 'lobsterai://settings/remoteControl' },
        { ...banner(), id: 43, linkUrl: 'lobsterai://settings/remoteDevices' },
        { ...banner(), id: 44, linkUrl: 'lobsterai://settings/dataPrivacy' },
      ],
    }, 1000)!;
    expect(getActiveCachedBanners(schedule, 1000).map(item => item.id)).toEqual(ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? [42, 43, 44] : [44]);
  });

  test('only reuses a cached schedule fetched for the same account', async () => {
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [banner()],
    }, 1000)!;
    storeMock.getItem.mockResolvedValue({ ...schedule, audienceKey: 'user:42:personal' });

    await expect(readCachedBannerSchedule(undefined, 2000, CLIENT_VERSION, 'user:42:personal'))
      .resolves.toMatchObject({ audienceKey: 'user:42:personal' });
    await expect(readCachedBannerSchedule(undefined, 2000, CLIENT_VERSION, 'user:7:personal'))
      .resolves.toBeNull();
    await expect(readCachedBannerSchedule(undefined, 2000, CLIENT_VERSION)).resolves.toBeNull();
  });

  test('expires a cached banner locally at its server offline time', () => {
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: '2026-08-27T04:05:00Z',
      clientVersion: CLIENT_VERSION,
      banners: [banner()],
    }, 1000)!;

    expect(getActiveCachedBanners(schedule, 1000 + 299_999)).toHaveLength(1);
    expect(getActiveCachedBanners(schedule, 1000 + 300_000)).toEqual([]);
    expect(expireCachedBannerSchedule(schedule, 1000 + 300_000).banners).toEqual([]);
  });

  test('reschedules when admin extends or shortens the offline time', () => {
    const original = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: '2026-08-27T04:05:00Z',
      clientVersion: CLIENT_VERSION,
      banners: [banner()],
    }, 0)!;
    const extended = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: '2026-08-27T04:10:00Z',
      clientVersion: CLIENT_VERSION,
      banners: [banner(undefined, '2026-08-27T04:10:00')],
    }, 0)!;
    const shortened = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [banner(undefined, '2026-08-27T03:59:59')],
    }, 0)!;

    expect(getNextBannerScheduleEventDelay(original, 0)).toBe(5 * 60 * 1000);
    expect(getNextBannerScheduleEventDelay(extended, 0)).toBe(10 * 60 * 1000);
    expect(getActiveCachedBanners(shortened, 0)).toEqual([]);
  });

  test('filters version-restricted banners without changing compatible order', () => {
    const unrestricted = { ...banner(), id: 1 };
    const incompatible = {
      ...banner(),
      id: 2,
      minClientVersion: '2026.8.27',
    };
    const compatible = {
      ...banner(),
      id: 3,
      minClientVersion: '2026.8.26',
    };
    const malformed = {
      ...banner(),
      id: 4,
      minClientVersion: 'latest',
    };
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [unrestricted, incompatible, compatible, malformed],
    }, SERVER_TIME_MS)!;

    expect(schedule.banners).toEqual([unrestricted, compatible]);
  });

  test('persists and restores a fresh schedule', async () => {
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [banner()],
    }, SERVER_TIME_MS)!;
    storeMock.getItem.mockResolvedValue(schedule);

    await saveCachedBannerSchedule(schedule);
    await expect(readCachedBannerSchedule(
      undefined,
      SERVER_TIME_MS,
      CLIENT_VERSION,
    )).resolves.toEqual({ ...schedule, audienceKey: GUEST_BANNER_AUDIENCE_KEY });
    expect(storeMock.setItem).toHaveBeenCalledWith(
      getSidebarBannerScheduleCacheKey(),
      schedule,
    );
    expect(getSidebarBannerScheduleCacheKey()).toBe(
      'client_sidebar_banner.schedule.desktop_sidebar.v2',
    );
  });

  test('rechecks cached banners against the currently running client version', async () => {
    const restricted = {
      ...banner(),
      minClientVersion: CLIENT_VERSION,
    };
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [restricted],
    }, SERVER_TIME_MS)!;
    storeMock.getItem.mockResolvedValue(schedule);

    await expect(readCachedBannerSchedule(
      undefined,
      SERVER_TIME_MS,
      '2026.8.25',
    )).resolves.toMatchObject({
      clientVersion: '2026.8.25',
      banners: [],
    });
  });

  test('rejects stale and clock-rollback cache entries', async () => {
    const schedule = createCachedBannerSchedule({
      serverTime: SERVER_TIME,
      nextRefreshAt: null,
      clientVersion: CLIENT_VERSION,
      banners: [banner()],
    }, 1000)!;
    storeMock.getItem.mockResolvedValue(schedule);

    await expect(readCachedBannerSchedule(
      undefined,
      1000 + SIDEBAR_BANNER_SCHEDULE_CACHE_MAX_AGE_MS + 1,
      CLIENT_VERSION,
    )).resolves.toBeNull();
    await expect(readCachedBannerSchedule(
      undefined,
      999,
      CLIENT_VERSION,
    )).resolves.toBeNull();
    expect(storeMock.removeItem).toHaveBeenCalledWith(getSidebarBannerScheduleCacheKey());
  });
});
