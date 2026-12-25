import { expect, test, vi } from 'vitest';

import { OfficeFileError } from '../../../shared/office/core/officeFile';
import { type WordPanelGuest, WordPanelIpc } from '../../../shared/office/word/constants';
import { type WordFileBridge, WordFileIpc } from '../../../shared/office/word/wordFile';
import { ShellIpc } from '../../../shared/shell/constants';

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(), exposeInMainWorld: vi.fn() }));
vi.mock('electron', () => ({ contextBridge: ipc, ipcRenderer: ipc }));

test('the Word panel reveals only the verified original for the active document', async () => {
  await import('./wordPanelPreload');
  const exposed = Object.fromEntries(ipc.exposeInMainWorld.mock.calls.map(([name, api]) => [name, api]));
  const guest: WordPanelGuest = exposed.wordPanelGuest;
  const word: WordFileBridge = exposed.electron.artifact.office.word;
  const reveal = exposed.electron.shell.showItemInFolder;
  guest.onPresent(() => {});
  const present = ipc.on.mock.calls.find(([channel]) => channel === WordPanelIpc.Present)![1];
  const filePath = '/report.docx';
  const originalCopyPath = '/originals/report.docx';
  const sessionId = 'handle';
  const edit = { sessionId, revision: 1, baseVersion: 'v1', bytes: new Uint8Array() };
  present({}, { filePath });
  ipc.invoke.mockResolvedValueOnce({ success: true, value: { sessionId, filePath } });
  await word.open(filePath);
  expect(ipc.invoke).toHaveBeenCalledWith(WordFileIpc.Open, filePath);
  expect(await reveal(originalCopyPath)).toEqual({ success: false });
  ipc.invoke.mockResolvedValueOnce({ success: false, code: OfficeFileError.InUse, originalCopyPath });
  await word.save(edit);
  expect(await reveal(filePath)).toEqual({ success: false });
  present({}, { filePath: '/other.docx' });
  expect(await reveal(originalCopyPath)).toEqual({ success: false });
  present({}, { filePath });
  ipc.invoke.mockResolvedValueOnce({ success: true });
  expect(await reveal(originalCopyPath)).toEqual({ success: true });
  expect(ipc.invoke).toHaveBeenLastCalledWith(ShellIpc.ShowItemInFolder, originalCopyPath);
  ipc.invoke.mockResolvedValueOnce({ success: false, code: OfficeFileError.Io });
  await word.save(edit);
  expect(await reveal(originalCopyPath)).toEqual({ success: false });
  ipc.invoke.mockResolvedValueOnce({ success: true, value: { version: 'v2', originalCopyPath } });
  await word.save(edit);
  await word.release(sessionId);
  expect(await reveal(originalCopyPath)).toEqual({ success: false });
});
