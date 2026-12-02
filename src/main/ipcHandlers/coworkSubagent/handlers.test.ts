import { ipcMain } from 'electron';
import { expect, it, vi } from 'vitest';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import { type CoworkSubagentHandlerDeps, registerCoworkSubagentHandlers } from './handlers';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

it('returns a structured list failure before a foreign read and after a pending read changes account', async () => {
  let epoch = 1;
  let allowed = false;
  const listSubagentRuns = vi.fn(async () => { epoch++; return [{ id: 'private' }]; });
  registerCoworkSubagentHandlers({
    captureAccount: () => { const start = epoch; return () => start === epoch; },
    canRead: () => allowed,
    getSubagentSessions: () => ({ listSubagentRuns }),
  } as unknown as CoworkSubagentHandlerDeps);
  const handle = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === CoworkIpcChannel.SubagentList)![1];
  const invoke = () => handle({} as Electron.IpcMainInvokeEvent, { parentSessionId: 'parent' });
  await expect(invoke()).resolves.toEqual({ success: false, error: expect.any(String) });
  expect(listSubagentRuns).not.toHaveBeenCalled();
  allowed = true;
  await expect(invoke()).resolves.toEqual({ success: false, error: expect.any(String) });
  expect(listSubagentRuns).toHaveBeenCalledOnce();
});
