import type Database from 'better-sqlite3';
import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { CompanionAnalyticsSource } from '../../shared/desktopCompanion/analytics';
import { DEFAULT_COMPANION_SKIN, DesktopCompanionIpc } from '../../shared/desktopCompanion/constants';
import { CompanionPortraitLibrary } from '../desktopCompanion/companionPortraitLibrary';
import type { DesktopCompanionManager } from '../desktopCompanion/desktopCompanionManager';

export class CompanionPortraitIntegration {
  readonly library: CompanionPortraitLibrary;

  constructor(
    db: Database.Database,
    private readonly mainWindow: () => BrowserWindow | null,
    private readonly companion: () => DesktopCompanionManager | null,
    private readonly savedImages: ReadonlyMap<string, { filePath: string }>,
  ) {
    this.library = new CompanionPortraitLibrary(db);
  }

  registerHandlers(): void {
    const assertSettings = (event: IpcMainInvokeEvent) => {
      if (event.sender !== this.mainWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Unknown companion portrait settings sender');
      }
    };
    ipcMain.handle(DesktopCompanionIpc.ListPortraits, event => {
      assertSettings(event);
      return this.library.list();
    });
    ipcMain.handle(DesktopCompanionIpc.DeletePortrait, (event, id: string) => {
      assertSettings(event);
      this.library.delete(id);
      const companion = this.companion();
      if (companion?.getState().preferences.skin === id) companion.setPreferences({ skin: DEFAULT_COMPANION_SKIN });
      this.notifyChanged();
    });
  }

  async save(sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean): Promise<{ id: string; applied: boolean }> {
    const id = await this.library.saveGenerated(this.savedImages, sessionId, args, isCurrent);
    const applied = args.apply === true && this.companion()?.setPreferences({ skin: id }, CompanionAnalyticsSource.System).success === true;
    this.notifyChanged();
    return { id, applied };
  }

  private notifyChanged(): void {
    const window = this.mainWindow();
    if (window && !window.isDestroyed()) window.webContents.send(DesktopCompanionIpc.PortraitsChanged);
  }
}
