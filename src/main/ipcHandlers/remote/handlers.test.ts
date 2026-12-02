import { expect, it, vi } from 'vitest';

import { RemoteIpc } from '../../../shared/remote/constants';

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle, on: vi.fn() }, dialog: {} }));

import { registerRemoteHandlers } from './handlers';

it('requires the current epoch before an access decision and fences the result after a same-user re-login', async () => {
  let epoch = 'first';
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const bridge = { decide: vi.fn(async () => { epoch = 'second'; }) };
  registerRemoteHandlers({
    sender: () => sender, owner: () => ({ userId: 'A', scopeKey: 'personal' }), epoch: () => epoch, bridge: () => bridge,
    state: vi.fn(), controller: () => null, sampleDisplay: vi.fn(), disable: vi.fn(), retryAccount: vi.fn(),
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const decide = handle.mock.calls.find(([name]) => name === RemoteIpc.Decide)![1];
  await expect(decide(event, 'id', 'approve')).rejects.toThrow('Account changed');
  await expect(decide(event, 'id', 'approve', 'previous')).rejects.toThrow('Account changed');
  expect(bridge.decide).not.toHaveBeenCalled();
  await expect(decide(event, 'id', 'approve', 'first')).rejects.toThrow('Account changed');
  expect(bridge.decide).toHaveBeenCalledOnce();
});
