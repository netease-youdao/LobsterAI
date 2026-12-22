import { expect, it, vi } from 'vitest';

import { RemoteInitializationFailure, RemoteIpc, RemoteSettingsError } from '../../../shared/remote/constants';

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle, on: vi.fn() }, dialog: {} }));

import { MobileRemoteAccountFence } from '../../libs/mobileRemoteAccountFence';
import { RemoteAccountTransition } from '../../remote/remoteAccountTransition';
import { RemoteInitializationError } from '../../remote/remoteInitialization';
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

it('only explicit enable recovers unreadable credentials, and a changed account cannot configure the new bridge', async () => {
  handle.mockClear();
  let epoch = 'before';
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const state = { enabled: false };
  const configure = vi.fn(async () => {});
  const recovery = vi.fn(async () => ({ configure }));
  registerRemoteHandlers({
    sender: () => sender, owner: () => ({ userId: 'A', scopeKey: 'personal' }), epoch: () => epoch,
    bridge: () => { throw new RemoteInitializationError(RemoteInitializationFailure.IdentityUnreadable); },
    recoverForEnable: recovery, state: () => state, controller: () => ({ state: () => state, notify: vi.fn(), restoreKeepAwake: vi.fn() }),
    sampleDisplay: vi.fn(), disable: vi.fn(), retryAccount: vi.fn(),
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];
  await submit(event, { retry: true, expectedAccountEpoch: epoch });
  expect(recovery).not.toHaveBeenCalled();
  await submit(event, { cloudSyncEnabled: true, expectedAccountEpoch: epoch });
  expect(configure).toHaveBeenCalledOnce();
  recovery.mockImplementationOnce(async () => { epoch = 'after'; return { configure }; });
  await expect(submit(event, { cloudSyncEnabled: true, expectedAccountEpoch: epoch })).rejects.toThrow();
  expect(configure).toHaveBeenCalledOnce();

  recovery.mockImplementationOnce(async () => {
    await submit(event, { cloudSyncEnabled: false, expectedAccountEpoch: epoch });
    return { configure };
  });
  await expect(submit(event, { cloudSyncEnabled: true, expectedAccountEpoch: epoch })).rejects.toThrow('superseded');
  expect(configure).toHaveBeenCalledOnce();
});

it.each(['ready', 'switched again', 'failed', 'disabled'] as const)(
  'waits for the actual account transition before enabling: %s', async outcome => {
    handle.mockClear();
    const frame = {};
    const sender = { isDestroyed: () => false, mainFrame: frame };
    const event = { sender, senderFrame: frame };
    let epoch = 'first';
    let finish!: () => void;
    const isolation = new Promise<void>(resolve => { finish = resolve; });
    const fence = new MobileRemoteAccountFence(new RemoteAccountTransition());
    const configure = vi.fn();
    const bridge = vi.fn(() => ({ configure }));
    const disable = vi.fn();
    const recoverForEnable = vi.fn();
    const retryAccount = vi.fn(() => fence.retry());
    const transition = vi.fn(async () => {
      await isolation;
      if (outcome === 'failed') throw new Error('Account configuration unavailable');
    });
    fence.change(transition);
    try {
      registerRemoteHandlers({
        sender: () => sender, epoch: () => epoch, owner: () => ({ userId: 'A', scopeKey: 'personal' }),
        bridge, disable, retryAccount, recoverForEnable,
        controller: () => ({ state: () => ({ enabled: true }), notify: vi.fn() }),
      } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
      const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];
      const request = submit(event, { cloudSyncEnabled: true, remoteControlEnabled: true, expectedAccountEpoch: epoch });
      expect(retryAccount).toHaveBeenCalledOnce();
      expect(bridge).not.toHaveBeenCalled();
      if (outcome === 'switched again') {
        epoch = 'next';
        fence.change(async () => {});
      }
      if (outcome === 'disabled') {
        await submit(event, { cloudSyncEnabled: false, expectedAccountEpoch: epoch });
        expect(disable).toHaveBeenCalledOnce();
      }
      finish();
      if (outcome === 'ready') {
        await request;
        expect(transition).toHaveBeenCalledOnce();
        expect(configure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cloudSyncEnabled: true, remoteControlEnabled: true }));
      } else {
        const reason = outcome === 'switched again' ? RemoteSettingsError.AccountChanged
          : outcome === 'failed' ? RemoteSettingsError.AccountNotReady : 'superseded';
        await expect(request).rejects.toThrow(reason);
        expect(bridge).not.toHaveBeenCalled();
      }
      expect(recoverForEnable).not.toHaveBeenCalled();
    } finally { finish(); fence.dispose(); }
  },
);

it.each([
  [RemoteInitializationFailure.DependencyUnavailable, true],
  [RemoteInitializationFailure.SecureStorageUnavailable, true],
  [RemoteInitializationFailure.LocalStorageUnavailable, true],
  [RemoteInitializationFailure.IdentityUnreadable, false],
  [RemoteInitializationFailure.IdentityInvalid, false],
] as const)('passes manual=%s when enabling after %s', async (initializationFailure, expectedManual) => {
  handle.mockClear();
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const epoch = 'epoch-1';
  const configure = vi.fn(async () => {});
  const bridge = vi.fn((_manual?: boolean) => ({ configure }));
  const state = { enabled: false, initializationFailure };
  registerRemoteHandlers({
    sender: () => sender,
    owner: () => ({ userId: 'A', scopeKey: 'personal' }),
    epoch: () => epoch,
    bridge,
    recoverForEnable: vi.fn(),
    state: () => state,
    controller: () => ({ state: () => state, notify: vi.fn(), restoreKeepAwake: vi.fn() }),
    sampleDisplay: vi.fn(),
    disable: vi.fn(),
    retryAccount: vi.fn(async () => {}),
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];
  await submit(event, { cloudSyncEnabled: true, remoteControlEnabled: true, expectedAccountEpoch: epoch });
  expect(bridge).toHaveBeenCalledExactlyOnceWith(expectedManual);
  expect(configure).toHaveBeenCalledOnce();
});

it('invokes onCloudSyncEnabled only on false->true cloud sync transition when not in recoveryNewTasksOnly', async () => {
  handle.mockClear();
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const epoch = 'epoch-1';
  const owner = { userId: 'A', scopeKey: 'personal' };
  let currentState: Record<string, unknown> = {
    accountEpoch: epoch,
    enabled: false,
    cloudSyncEnabled: false,
    remoteControlEnabled: false,
    recoveryNewTasksOnly: false,
  };
  const onCloudSyncEnabled = vi.fn();
  const configure = vi.fn(async (changes: { cloudSyncEnabled?: boolean; enabled?: boolean; retry?: boolean }) => {
    if (changes.cloudSyncEnabled !== undefined || changes.enabled !== undefined) {
      const next = Boolean(changes.cloudSyncEnabled ?? changes.enabled);
      currentState = { ...currentState, enabled: next, cloudSyncEnabled: next };
    }
    return currentState;
  });
  registerRemoteHandlers({
    sender: () => sender,
    owner: () => owner,
    epoch: () => epoch,
    state: () => currentState,
    controller: () => ({ state: () => currentState, notify: vi.fn(), restoreKeepAwake: vi.fn() }),
    bridge: () => ({ configure }),
    recoverForEnable: vi.fn(),
    sampleDisplay: vi.fn(),
    disable: vi.fn(),
    retryAccount: vi.fn(async () => {}),
    onCloudSyncEnabled,
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];

  // false -> true fires onCloudSyncEnabled once
  await submit(event, { cloudSyncEnabled: true, expectedAccountEpoch: epoch });
  expect(onCloudSyncEnabled).toHaveBeenCalledExactlyOnceWith(owner);

  // retry while already enabled does not re-fire
  await submit(event, { retry: true, expectedAccountEpoch: epoch });
  expect(onCloudSyncEnabled).toHaveBeenCalledTimes(1);

  // recoveryNewTasksOnly suppresses auto-restore
  currentState = { ...currentState, enabled: false, cloudSyncEnabled: false, recoveryNewTasksOnly: true };
  await submit(event, { cloudSyncEnabled: true, expectedAccountEpoch: epoch });
  expect(onCloudSyncEnabled).toHaveBeenCalledTimes(1);
});

it('explicit identity reset reinitializes credentials and immediately turns cloud sync on', async () => {
  handle.mockClear();
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const epoch = 'epoch-1';
  const owner = { userId: 'A', scopeKey: 'personal' };
  let currentState: Record<string, unknown> = {
    accountEpoch: epoch,
    enabled: false,
    cloudSyncEnabled: false,
    remoteControlEnabled: false,
    recoveryNewTasksOnly: true,
    initializationFailure: RemoteInitializationFailure.IdentityUnreadable,
  };
  const configure = vi.fn(async (changes: { cloudSyncEnabled?: boolean }) => {
    if (changes.cloudSyncEnabled) {
      currentState = {
        ...currentState,
        enabled: true,
        cloudSyncEnabled: true,
        initializationFailure: undefined,
      };
    }
    return currentState;
  });
  const resetIdentity = vi.fn(async () => ({ bridge: { configure }, outcome: 'reset_completed' }));
  const onCloudSyncEnabled = vi.fn();
  registerRemoteHandlers({
    sender: () => sender,
    owner: () => owner,
    epoch: () => epoch,
    state: () => currentState,
    controller: () => ({ state: () => currentState, notify: vi.fn(), restoreKeepAwake: vi.fn() }),
    bridge: () => { throw new RemoteInitializationError(RemoteInitializationFailure.IdentityUnreadable); },
    recoverForEnable: vi.fn(),
    resetIdentity,
    sampleDisplay: vi.fn(),
    disable: vi.fn(),
    retryAccount: vi.fn(async () => {}),
    onCloudSyncEnabled,
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];

  const next = await submit(event, { resetIdentity: true, expectedAccountEpoch: epoch });
  expect(resetIdentity).toHaveBeenCalledOnce();
  expect(configure).toHaveBeenCalledExactlyOnceWith({ cloudSyncEnabled: true });
  expect(next).toMatchObject({ enabled: true, cloudSyncEnabled: true });
  expect(onCloudSyncEnabled).not.toHaveBeenCalled();
});

it('manual retry attempts lossless recovery without ever triggering reset', async () => {
  handle.mockClear();
  const frame = {};
  const sender = { isDestroyed: () => false, mainFrame: frame };
  const event = { sender, senderFrame: frame };
  const epoch = 'epoch-1';
  const configure = vi.fn(async () => {});
  const recoverLossless = vi.fn(async () => null);
  const resetIdentity = vi.fn();
  const state = { enabled: false, initializationFailure: RemoteInitializationFailure.IdentityUnreadable };
  registerRemoteHandlers({
    sender: () => sender,
    owner: () => ({ userId: 'A', scopeKey: 'personal' }),
    epoch: () => epoch,
    state: () => state,
    controller: () => ({ state: () => state, notify: vi.fn(), restoreKeepAwake: vi.fn() }),
    bridge: () => { throw new RemoteInitializationError(RemoteInitializationFailure.IdentityUnreadable); },
    recoverForEnable: vi.fn(),
    recoverLossless,
    resetIdentity,
    sampleDisplay: vi.fn(),
    disable: vi.fn(),
    retryAccount: vi.fn(async () => {}),
  } as unknown as Parameters<typeof registerRemoteHandlers>[0]);
  const submit = handle.mock.calls.find(([name]) => name === RemoteIpc.Configure)![1];

  await submit(event, { retry: true, expectedAccountEpoch: epoch });
  expect(recoverLossless).toHaveBeenCalledOnce();
  expect(resetIdentity).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();

  recoverLossless.mockResolvedValueOnce({ configure } as unknown as null);
  await submit(event, { retry: true, expectedAccountEpoch: epoch });
  expect(configure).toHaveBeenCalledOnce();
});
