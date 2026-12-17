import type { IpcMainEvent, WebContents } from 'electron';
import { expect, test, vi } from 'vitest';

import { NetworkIpcChannel, NetworkStatus } from '../../../shared/network/constants';
import { registerNetworkStatusHandler } from './handlers';

const main = vi.hoisted(() => ({ on: vi.fn(), removeAllListeners: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: main }));

test('only main-window online events wake remote control, including when IM is unavailable', () => {
  const mainFrame = {};
  const sender = { mainFrame, isDestroyed: () => false } as unknown as WebContents;
  const event = { sender, senderFrame: mainFrame } as IpcMainEvent;
  const blocked = vi.fn(() => false);
  const reconnectRemote = vi.fn(), reconnectIm = vi.fn();
  registerNetworkStatusHandler({ sender: () => sender, blocked, reconnectRemote, reconnectIm });
  expect(main.removeAllListeners).toHaveBeenCalledWith(NetworkIpcChannel.StatusChange);
  expect(main.on).toHaveBeenCalledWith(NetworkIpcChannel.StatusChange, expect.any(Function));
  const handle = main.on.mock.calls[0][1];
  handle(event, NetworkStatus.Offline);
  handle(event, null);
  handle({ ...event, senderFrame: {} }, NetworkStatus.Online);
  handle({ ...event, sender: {} }, NetworkStatus.Online);
  blocked.mockReturnValueOnce(true);
  handle(event, NetworkStatus.Online);
  expect(reconnectRemote).not.toHaveBeenCalled();
  expect(reconnectIm).not.toHaveBeenCalled();
  handle(event, NetworkStatus.Online);
  expect(reconnectRemote).toHaveBeenCalledOnce();
  expect(reconnectIm).toHaveBeenCalledOnce();
});
