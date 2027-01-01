import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';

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

interface StoreHandlerDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  mainPageUrl: string;
  getMainContents: () => WebContents | undefined;
  getCompanionSurface: (sender: WebContents) => DesktopCompanionSurface | undefined;
  getOwnerAccountKey: () => string | null;
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => Promise<void>;
  remove: (key: string) => void;
}

const desktopPreferences = new Set<string>([
  LogReporterStoreKey.AppConfig,
  LogReporterStoreKey.InstallationUuid,
  DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
  ...Object.values(RendererPreferenceKey),
]);

function allowsDesktopKey(key: string, action: StoreIpc, deps: StoreHandlerDeps): boolean {
  if (key === RendererPreferenceKey.UpdateCardCollapsedVersion) return true;
  for (const placement of Object.values(ClientBannerPlacement)) {
    if (key === bannerScheduleKey(placement)) return true;
    if (action === StoreIpc.Remove) continue;
    if (key === bannerDismissKey(placement)) return true;
    // Old banner dismissals include banner IDs and timestamps. Only migration reads them.
    const prefix = bannerPreferencePrefix(placement);
    if (action === StoreIpc.Get && key.startsWith(prefix)) {
      const versions = key.slice(prefix.length);
      return versions === 'empty' || /^\d+:[0-9T:.+Z v-]+$/.test(versions);
    }
  }
  if (action === StoreIpc.Remove) return false;
  if (desktopPreferences.has(key)) return true;
  if (key.startsWith(RendererPreferencePrefix.DailyCheckIn)) {
    return /^[A-Za-z0-9_-]{1,128}\.\d{1,16}$/.test(key.slice(RendererPreferencePrefix.DailyCheckIn.length));
  }
  for (const prefix of [RendererPreferencePrefix.LowCredit, RendererPreferencePrefix.PurchaseGuide]) {
    if (key.startsWith(prefix)) {
      const owner = deps.getOwnerAccountKey();
      return !!owner && key === prefix + owner;
    }
  }
  return false;
}

// Match the loaded document as well as the live window. A navigation must not
// inherit access to the store. Query parameters select a surface, never a role.
const documentUrl = (url: string) => url.split(/[?#]/, 1)[0];

export function registerStoreHandlers(deps: StoreHandlerDeps): void {
  const mainPage = documentUrl(new URL(deps.mainPageUrl).href);
  const composerPage = new URL('companion-composer.html', mainPage).href;
  const toolsPage = new URL('desktop-companion.html', mainPage).href;

  function rendererKey(event: IpcMainInvokeEvent, key: unknown, action: StoreIpc): string {
    const { sender, senderFrame } = event;
    if (typeof key !== 'string' || !senderFrame || sender.isDestroyed() || senderFrame !== sender.mainFrame) {
      throw new Error('Store key unavailable to renderer');
    }
    const page = documentUrl(senderFrame.url);
    if (sender === deps.getMainContents()) {
      if (page === mainPage && allowsDesktopKey(key, action, deps)) return key;
    } else if (action === StoreIpc.Get) {
      const surface = deps.getCompanionSurface(sender);
      if (surface === DesktopCompanionSurface.Panel && page === composerPage
        && (key === LogReporterStoreKey.AppConfig || key === LogReporterStoreKey.InstallationUuid
          || key === RendererPreferenceKey.AgentPresetSettings)) return key;
      if ((surface === DesktopCompanionSurface.Selection || surface === DesktopCompanionSurface.LanguageTools)
        && page === toolsPage && key === LogReporterStoreKey.AppConfig) return key;
    }
    throw new Error('Store key unavailable to renderer');
  }

  let firstStoreGetLogged = false;
  deps.ipcMain.handle(StoreIpc.Get, (event, input: unknown) => {
    const key = rendererKey(event, input, StoreIpc.Get);
    if (!firstStoreGetLogged) {
      firstStoreGetLogged = true;
      console.log('[Main] first store:get IPC received from renderer');
    }
    return deps.get(key);
  });
  deps.ipcMain.handle(StoreIpc.Set, (event, key: unknown, value: unknown) =>
    deps.set(rendererKey(event, key, StoreIpc.Set), value));
  deps.ipcMain.handle(StoreIpc.Remove, (event, key: unknown) =>
    deps.remove(rendererKey(event, key, StoreIpc.Remove)));
}
