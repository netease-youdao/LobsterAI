import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type Database from 'better-sqlite3';
import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { CompanionAnalyticsSource } from '../../shared/desktopCompanion/analytics';
import { DEFAULT_COMPANION_SKIN, DesktopCompanionIpc } from '../../shared/desktopCompanion/constants';
import { CompanionPortraitLibrary } from '../desktopCompanion/companionPortraitLibrary';
import { previousCompanionSource } from '../desktopCompanion/companionPortraitRepair';
import type { DesktopCompanionManager } from '../desktopCompanion/desktopCompanionManager';

export class CompanionPortraitIntegration {
  readonly library: CompanionPortraitLibrary;

  constructor(
    private readonly db: Database.Database,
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

  async save(sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean, verifiedFiles?: string[]): Promise<{ id: string; applied: boolean }> {
    const images = verifiedFiles ? new Map(verifiedFiles.map(filePath => [sessionId + ':' + filePath, { filePath }])) : this.savedImages;
    const id = await this.library.saveGenerated(images, sessionId, args, isCurrent);
    const applied = args.apply === true && this.companion()?.setPreferences({ skin: id }, CompanionAnalyticsSource.System).success === true;
    this.notifyChanged();
    return { id, applied };
  }

  async repair(sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean) {
    const old = previousCompanionSource(this.db, sessionId, typeof args.name === 'string' ? args.name.trim() : undefined);
    const images = new Map(Object.entries(old.actionSheets).map(([sheet, value]) => {
      const filePath = value.startsWith('file:') ? fileURLToPath(value) : value;
      if (!path.isAbsolute(filePath)) throw new Error('The original action sheet is no longer available.');
      return [sessionId + ':' + sheet, { filePath }];
    }));
    const id = await this.library.saveGenerated(images, sessionId, { name: old.name, actionSheets: old.actionSheets }, isCurrent, old.id);
    const companion = this.companion();
    const select = args.apply === true || companion?.getState().preferences.skin === old.id;
    const applied = select && companion?.setPreferences({ skin: id }, CompanionAnalyticsSource.System).success === true;
    this.notifyChanged();
    return { portraitId: id, applied, actionSheets: old.actionSheets };
  }

  private notifyChanged(): void {
    const window = this.mainWindow();
    if (window && !window.isDestroyed()) window.webContents.send(DesktopCompanionIpc.PortraitsChanged);
  }
}
