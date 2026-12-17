import type { BrowserWindow, IpcMain } from 'electron';
import { expect, test, vi } from 'vitest';

import { BrowserIpc } from '../../../shared/browserWebAccess/constants';
import { XInput, XLoginAction } from '../../../shared/browserWebAccess/xLogin';
import { registerXLoginHandlers } from './handlers';

test('only accepts X login and input from the main window top frame', async () => {
  const ipc = { handle: vi.fn(), on: vi.fn() };
  const host = { handleXLogin: vi.fn().mockResolvedValue(true), sendXInput: vi.fn().mockResolvedValue(undefined) };
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame };
  const window = { isDestroyed: () => false, webContents: sender };
  registerXLoginHandlers({
    ipcMain: ipc as unknown as IpcMain,
    getMainWindow: () => window as unknown as BrowserWindow,
    getHost: () => host,
  });
  const [[channel, act]] = ipc.handle.mock.calls;
  const [[inputChannel, send]] = ipc.on.mock.calls;
  expect(channel).toBe(BrowserIpc.XLogin);
  expect(inputChannel).toBe(BrowserIpc.XInput);
  const request = { pageId: 2, action: XLoginAction.Open };
  const input = { pageId: 2, kind: XInput.Click, x: 0.3, y: 0.3 };
  for (const other of [{ ...event, sender: {} }, { ...event, senderFrame: {} }, { ...event, senderFrame: null }]) {
    expect(await act(other, request)).toBe(false);
    send(other, input);
  }
  expect(await act(event, { ...request, action: 'invalid' })).toBe(false);
  expect(await act(event, { ...request, pageId: NaN })).toBe(false);
  expect(host.handleXLogin).not.toHaveBeenCalled();
  expect(host.sendXInput).not.toHaveBeenCalled();
  expect(await act(event, request)).toBe(true);
  send(event, input);
  expect(host.handleXLogin).toHaveBeenCalledExactlyOnceWith(request);
  expect(host.sendXInput).toHaveBeenCalledExactlyOnceWith(input);
});
