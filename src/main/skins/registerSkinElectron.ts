import { app, BrowserWindow, ipcMain, protocol } from 'electron';

import {
  SkinAssetSlot,
  type SkinBackdropVisibility,
  SkinIpc,
  SkinParticleDensity,
  SkinProtocol,
  SkinRecordStatus,
} from '../../shared/skin/constants';
import type {
  SkinApplyResponse,
  SkinBindThemeResponse,
  SkinDeactivateResponse,
  SkinDeleteResponse,
  SkinGetActiveResponse,
  SkinListResponse,
  SkinSetBackdropVisibilityResponse,
} from '../../shared/skin/types';
import { presentSkin } from './skinPresentation';
import { createSkinProtocolHandler } from './skinProtocol';
import type { SkinStore } from './skinStore';

export const SKIN_PRIVILEGED_SCHEME = {
  scheme: SkinProtocol.Scheme,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
} as const;

export const notifySkinChanged = (): void => {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send(SkinIpc.Changed);
  });
};

export function registerSkinElectronIntegration(store: SkinStore): void {
  let lastAppearance: string | undefined;
  protocol.handle(SkinProtocol.Scheme, createSkinProtocolHandler({
    rootDir: store.rootDir,
    resolveAsset: (skinId, slot) => store.resolveProtocolAsset(skinId, slot),
  }));

  ipcMain.handle(SkinIpc.GetActive, async (): Promise<SkinGetActiveResponse> => {
    try {
      const started = performance.now();
      const activeSkin = await store.getActive();
      // Correlate slow starts with rendering load without logging names,
      // local paths, prompts, artwork or user/skin identifiers.
      const background = activeSkin?.assets[SkinAssetSlot.WorkspaceBackdrop];
      const compositing = app.getGPUFeatureStatus().gpu_compositing;
      const appearance = `active=${!!activeSkin} backdrop=${background?.width ?? 0}x${background?.height ?? 0}`
        + ` particles=${activeSkin?.presentation?.effects?.particleDensity ?? SkinParticleDensity.None} compositing=${compositing}`;
      if (lastAppearance !== appearance) {
        lastAppearance = appearance;
        console.log(`[Skin] ${appearance} lookupMs=${Math.round(performance.now() - started)}`);
      }
      return {
        success: true,
        activeSkin: activeSkin ? presentSkin(activeSkin) : null,
        softwareCompositing: compositing?.endsWith('_software') === true,
      };
    } catch (error) {
      console.error('[Skin] failed to load active skin:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load active skin',
      };
    }
  });

  ipcMain.handle(SkinIpc.List, async (): Promise<SkinListResponse> => {
    try {
      const skins = await store.listSkins();
      return {
        success: true,
        skins: skins
          .filter(skin => skin.status === SkinRecordStatus.Ready)
          .map(presentSkin),
      };
    } catch (error) {
      console.error('[Skin] failed to list skins:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list skins',
      };
    }
  });

  ipcMain.handle(SkinIpc.Apply, async (
    _event,
    skinId: string,
    boundThemeId?: string,
  ): Promise<SkinApplyResponse> => {
    try {
      const activeSkin = await store.apply(skinId, boundThemeId);
      notifySkinChanged();
      return {
        success: true,
        activeSkin: presentSkin(activeSkin),
      };
    } catch (error) {
      console.error('[Skin] failed to apply skin:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to apply skin',
      };
    }
  });

  ipcMain.handle(SkinIpc.BindTheme, async (
    _event,
    skinId: string,
    themeId: string,
  ): Promise<SkinBindThemeResponse> => {
    try {
      const skin = await store.bindTheme(skinId, themeId);
      notifySkinChanged();
      return {
        success: true,
        skin: presentSkin(skin),
      };
    } catch (error) {
      console.error('[Skin] failed to bind skin theme:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to bind skin theme',
      };
    }
  });

  ipcMain.handle(SkinIpc.SetBackdropVisibility, async (
    _event,
    skinId: string,
    visibility: SkinBackdropVisibility,
  ): Promise<SkinSetBackdropVisibilityResponse> => {
    try {
      const skin = await store.setBackdropVisibility(skinId, visibility);
      notifySkinChanged();
      return {
        success: true,
        skin: presentSkin(skin),
      };
    } catch (error) {
      console.error('[Skin] failed to update skin backdrop visibility:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update skin backdrop visibility',
      };
    }
  });

  ipcMain.handle(SkinIpc.Deactivate, async (): Promise<SkinDeactivateResponse> => {
    try {
      await store.deactivate();
      notifySkinChanged();
      return { success: true };
    } catch (error) {
      console.error('[Skin] failed to deactivate skin:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to deactivate skin',
      };
    }
  });

  ipcMain.handle(SkinIpc.Delete, async (_event, skinId: string): Promise<SkinDeleteResponse> => {
    try {
      const result = await store.deleteSkin(skinId);
      notifySkinChanged();
      return {
        success: true,
        wasActive: result.wasActive,
      };
    } catch (error) {
      console.error('[Skin] failed to delete skin:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete skin',
      };
    }
  });
}
