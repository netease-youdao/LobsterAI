import { describe, expect, test, vi } from 'vitest';

import {
  SkinAssetSlot,
  SkinBackdropVisibility,
  SkinParticleDensity,
  SkinPreferredAppearance,
  SkinPresentationMode,
} from '../../shared/skin/constants';
import {
  buildSkinAssetUrl,
  normalizeActiveSkin,
  normalizeSkinList,
  observeSkinFrameDelays,
  skinService,
} from './skin';

test('uses only the current compositor hint and leaves saved skin metadata intact', async () => {
  const activeSkin = {
    id: 'art',
    softwareCompositing: true,
    assets: { [SkinAssetSlot.WorkspaceBackdrop]: 'lobster-skin://asset/art/workspace.backdrop' },
  };
  const getActive = vi.fn()
    .mockResolvedValueOnce({ success: true, activeSkin })
    .mockResolvedValueOnce({ success: true, activeSkin, softwareCompositing: true })
    .mockResolvedValueOnce({ success: true, activeSkin, softwareCompositing: false })
    .mockResolvedValueOnce({ success: true, activeSkin: null, softwareCompositing: true });
  try {
    vi.stubGlobal('window', { electron: { skin: { getActive } } });
    const original = normalizeActiveSkin(activeSkin);
    expect(original).not.toHaveProperty('softwareCompositing');
    await expect(skinService.getActive()).resolves.toEqual(original);
    await expect(skinService.getActive()).resolves.toEqual({ ...original, softwareCompositing: true });
    await expect(skinService.getActive()).resolves.toEqual(original);
    await expect(skinService.getActive()).resolves.toBeNull();
    expect(normalizeSkinList([activeSkin])).toEqual([original]);
  } finally { vi.unstubAllGlobals(); }
});

test('keeps sparse particles static only for large active backgrounds on software compositing', async () => {
  const url = 'lobster-skin://asset/art/workspace.backdrop';
  const activeSkin = {
    id: 'art',
    staticParticles: true,
    assets: {
      [SkinAssetSlot.WorkspaceBackdrop]: { url, width: 7680, height: 4320 },
      [SkinAssetSlot.HomeEmblem]: { url: 'lobster-skin://asset/art/home.emblem', width: 512, height: 512 },
    },
  };
  const smaller = {
    ...activeSkin,
    assets: { [SkinAssetSlot.WorkspaceBackdrop]: { url, width: 3840, height: 2160 } },
  };
  const getActive = vi.fn()
    .mockResolvedValueOnce({ success: true, activeSkin, softwareCompositing: true })
    .mockResolvedValueOnce({ success: true, activeSkin, softwareCompositing: false })
    .mockResolvedValueOnce({ success: true, activeSkin: smaller, softwareCompositing: true })
    .mockResolvedValueOnce({ success: true, activeSkin: { manifest: activeSkin }, softwareCompositing: true });
  try {
    vi.stubGlobal('window', { electron: { skin: { getActive } } });
    const original = normalizeActiveSkin(activeSkin);
    expect(original).not.toHaveProperty('staticParticles');
    await expect(skinService.getActive()).resolves.toEqual({ ...original, softwareCompositing: true, staticParticles: true });
    await expect(skinService.getActive()).resolves.toEqual(original);
    await expect(skinService.getActive()).resolves.toEqual({ ...normalizeActiveSkin(smaller), softwareCompositing: true });
    await expect(skinService.getActive()).resolves.toEqual({ ...original, softwareCompositing: true });
  } finally { vi.unstubAllGlobals(); }
});

test('reports only slow visible frames, once per minute, without content or attribution', () => {
  const log = vi.fn(), disconnect = vi.fn();
  const visibility = { hidden: true };
  let callback: (list: { getEntries(): Array<{ duration: number }> }) => void;
  const sample = (duration: number) => callback({ getEntries: () => [{ duration, name: 'private-asset' }] });
  try {
    vi.useFakeTimers();
    vi.stubGlobal('document', visibility);
    vi.stubGlobal('window', { electron: { log: { fromRenderer: log } } });
    vi.stubGlobal('PerformanceObserver', class {
      static supportedEntryTypes = ['long-animation-frame'];
      constructor(fn: typeof callback) { callback = fn; }
      observe = vi.fn();
      disconnect = disconnect;
    });
    const stop = observeSkinFrameDelays(true);
    sample(250);
    visibility.hidden = false;
    sample(140);
    expect(log).not.toHaveBeenCalled();
    sample(286.8);
    sample(480);
    expect(log.mock.calls).toEqual([['warn', 'Skin', 'Long animation frame active=true durationMs=287']]);
    vi.advanceTimersByTime(60_000);
    sample(300);
    expect(log).toHaveBeenCalledTimes(2);
    stop?.();
    expect(disconnect).toHaveBeenCalledOnce();
    vi.stubGlobal('PerformanceObserver', undefined);
    expect(observeSkinFrameDelays(false)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe('normalizeActiveSkin', () => {
  test('keeps only the supported image slots and theme binding metadata', () => {
    const skin = normalizeActiveSkin({
      skin: {
        id: 'sunset-glass',
        name: 'Sunset Glass',
        baseThemeId: 'sakura',
        boundThemeId: 'midnight',
        presentation: {
          mode: SkinPresentationMode.ImmersiveShell,
          palette: {
            canvas: '#12090b',
            panel: '#1d0d10',
            panelRaised: '#2a1216',
            accent: '#e5b941',
            accentForeground: '#160b0d',
            accentAlt: '#d85a45',
            foreground: '#f7eee8',
            muted: '#c7aaa5',
            border: '#745126',
          },
          art: { focusX: 0.72, focusY: 0.42 },
          effects: { particleDensity: SkinParticleDensity.Sparse },
        },
        css: 'body { display: none; }',
        assets: {
          [SkinAssetSlot.WorkspaceBackdrop]: {
            url: 'lobster-skin://asset/sunset-glass/workspace.backdrop',
            hash: 'backdrop-hash',
          },
          [SkinAssetSlot.HomeEmblem]: 'lobster-skin://asset/sunset-glass/home.emblem',
          'sidebar.icon': 'lobster-skin://asset/sunset-glass/sidebar.icon',
        },
      },
    });

    expect(skin).toEqual({
      id: 'sunset-glass',
      name: 'Sunset Glass',
      baseThemeId: 'sakura',
      boundThemeId: 'midnight',
      presentation: {
        mode: SkinPresentationMode.ImmersiveShell,
        preferredAppearance: SkinPreferredAppearance.Dark,
        palette: {
          canvas: '#12090b',
          panel: '#1d0d10',
          panelRaised: '#2a1216',
          accent: '#e5b941',
          accentForeground: '#160b0d',
          accentAlt: '#d85a45',
          foreground: '#f7eee8',
          muted: '#c7aaa5',
          border: '#745126',
        },
        art: { focusX: 0.72, focusY: 0.42 },
        effects: { particleDensity: SkinParticleDensity.Sparse },
      },
      assets: {
        [SkinAssetSlot.WorkspaceBackdrop]: {
          url: 'lobster-skin://asset/sunset-glass/workspace.backdrop',
          cacheKey: 'backdrop-hash',
        },
        [SkinAssetSlot.HomeEmblem]: {
          url: 'lobster-skin://asset/sunset-glass/home.emblem',
        },
      },
    });
  });

  test('accepts manifest metadata with separately resolved asset URLs', () => {
    const skin = normalizeActiveSkin({
      manifest: {
        id: 'paper-cut',
        baseThemeId: 'paper',
        boundThemeId: 'dawn',
      },
      assetUrls: {
        [SkinAssetSlot.WorkspaceBackdrop]: 'lobster-skin://asset/paper-cut/workspace.backdrop',
        [SkinAssetSlot.HomeEmblem]: 'lobster-skin://asset/paper-cut/home.emblem',
      },
    });

    expect(skin?.id).toBe('paper-cut');
    expect(skin?.baseThemeId).toBe('paper');
    expect(skin?.boundThemeId).toBe('dawn');
    expect(skin?.assets[SkinAssetSlot.HomeEmblem]?.url).toContain('home.emblem');
  });

  test('returns null when no supported image asset is available', () => {
    expect(normalizeActiveSkin({
      id: 'unsafe',
      assets: { 'sidebar.icon': 'lobster-skin://asset/unsafe/sidebar.icon' },
    })).toBeNull();
    expect(normalizeActiveSkin({
      id: 'remote',
      assets: {
        [SkinAssetSlot.WorkspaceBackdrop]: 'https://example.test/background.png',
      },
    })).toBeNull();
    expect(normalizeActiveSkin({ success: true, skin: null })).toBeNull();
  });

  test('preserves backdropVisibility and supports backdrop-only skins without home.emblem', () => {
    const skin = normalizeActiveSkin({
      id: 'direct-wallpaper',
      name: 'Pandaria',
      presentation: {
        mode: SkinPresentationMode.ImmersiveShell,
        palette: {
          canvas: '#12090b',
          panel: '#1d0d10',
          panelRaised: '#2a1216',
          accent: '#e5b941',
          accentForeground: '#160b0d',
          accentAlt: '#d85a45',
          foreground: '#f7eee8',
          muted: '#c7aaa5',
          border: '#745126',
        },
        backdropVisibility: SkinBackdropVisibility.Vivid,
      },
      assets: {
        [SkinAssetSlot.WorkspaceBackdrop]: {
          url: 'lobster-skin://asset/direct-wallpaper/workspace.backdrop',
          cacheKey: 'backdrop-hash',
        },
      },
    });

    expect(skin?.presentation?.backdropVisibility).toBe(SkinBackdropVisibility.Vivid);
    expect(skin?.assets[SkinAssetSlot.WorkspaceBackdrop]?.url).toContain('workspace.backdrop');
    expect(skin?.assets[SkinAssetSlot.HomeEmblem]).toBeUndefined();
  });
});

describe('normalizeSkinList', () => {
  test('keeps reusable managed skins and ignores invalid list entries', () => {
    const skins = normalizeSkinList({
      success: true,
      skins: [
        {
          id: 'three-kingdoms',
          name: '三国蜀汉 Q 版',
          assets: {
            [SkinAssetSlot.WorkspaceBackdrop]: 'lobster-skin://asset/three-kingdoms/workspace.backdrop',
            [SkinAssetSlot.HomeEmblem]: 'lobster-skin://asset/three-kingdoms/home.emblem',
          },
        },
        {
          id: 'remote-only',
          assets: {
            [SkinAssetSlot.WorkspaceBackdrop]: 'https://example.test/background.png',
          },
        },
      ],
    });

    expect(skins).toHaveLength(1);
    expect(skins[0]).toMatchObject({
      id: 'three-kingdoms',
      name: '三国蜀汉 Q 版',
    });
  });
});

describe('buildSkinAssetUrl', () => {
  test('keeps managed skin protocol URLs because they already contain a content hash', () => {
    expect(buildSkinAssetUrl({
      url: 'lobster-skin://asset/demo/workspace.backdrop?v=backdrop-hash',
      cacheKey: 'sha 256',
    }, 3)).toBe('lobster-skin://asset/demo/workspace.backdrop?v=backdrop-hash');
  });

  test('falls back to the refresh version for generic URLs without mutating inline URLs', () => {
    expect(buildSkinAssetUrl({ url: 'https://example.test/home.emblem?size=small#preview' }, 7))
      .toBe('https://example.test/home.emblem?size=small&skin_v=7#preview');
    expect(buildSkinAssetUrl({ url: 'data:image/png;base64,AAAA' }, 7))
      .toBe('data:image/png;base64,AAAA');
  });
});
