import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

import { WordPanelAction, type WordPanelGuest, WordPanelIpc, type WordPanelPresentation, type WordPanelSessionAction } from '../../../shared/office/word/constants';
import type { WordFileBridge } from '../../../shared/office/word/wordFile';
import { ShellIpc } from '../../../shared/shell/constants';
import { createOfficeBridges } from '../officePreloadBridges';

let active: WordPanelPresentation | null = null;
const guest: WordPanelGuest = {
  ready: () => ipcRenderer.send(WordPanelIpc.Ready),
  presented: token => ipcRenderer.send(WordPanelIpc.Presented, token),
  action: event => ipcRenderer.send(WordPanelIpc.Action, event),
  onPresent: listener => {
    const handler = (_event: IpcRendererEvent, panel: WordPanelPresentation | null) => { active = panel; listener(panel); };
    ipcRenderer.on(WordPanelIpc.Present, handler);
    return () => { ipcRenderer.removeListener(WordPanelIpc.Present, handler); };
  },
  onSession: listener => {
    const handler = async (event: IpcRendererEvent, request: { action: WordPanelSessionAction; filePath: string }) => {
      const [port] = event.ports;
      try { port.postMessage(await listener(request.action, request.filePath)); }
      catch { port.postMessage(null); }
      finally { port.close(); }
    };
    ipcRenderer.on(WordPanelIpc.Session, handler);
    return () => { ipcRenderer.removeListener(WordPanelIpc.Session, handler); };
  },
};

// The isolated panel can reveal only a copy returned by main for the displayed document.
const word = createOfficeBridges(ipcRenderer).word;
const sessions = new Map<string, { paths: Set<string>; originalCopyPath?: string }>();
const files: WordFileBridge = {
  ...word,
  open: async filePath => {
    const result = await word.open(filePath);
    if (result.success) {
      const { sessionId, filePath: canonicalPath } = result.value;
      const session = sessions.get(sessionId) ?? { paths: new Set([canonicalPath]) };
      session.paths.add(filePath);
      sessions.set(sessionId, session);
    }
    return result;
  },
  save: async request => {
    const result = await word.save(request);
    const session = sessions.get(request.sessionId);
    if (session) session.originalCopyPath = result.success === true ? result.value.originalCopyPath : result.originalCopyPath;
    return result;
  },
  release: sessionId => {
    sessions.delete(sessionId);
    return word.release(sessionId);
  },
};

contextBridge.exposeInMainWorld('wordPanelGuest', guest);
contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  artifact: { office: { word: files } },
  dialog: { readFileAsDataUrl: (filePath: string) => ipcRenderer.invoke(WordPanelIpc.ReadPreview, filePath) },
  shell: {
    openPath: (filePath: string) => {
      if (!active || filePath !== active.filePath) return { success: false };
      guest.action({ token: active.token, action: WordPanelAction.OpenExternal });
      return { success: true };
    },
    showItemInFolder: (filePath: string) => {
      if (active && filePath) {
        for (const session of sessions.values()) {
          if (session.paths.has(active.filePath) && session.originalCopyPath === filePath) {
            return ipcRenderer.invoke(ShellIpc.ShowItemInFolder, filePath);
          }
        }
      }
      return { success: false };
    },
  },
});
