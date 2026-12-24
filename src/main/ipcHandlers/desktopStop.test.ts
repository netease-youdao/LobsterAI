import type { WebContents } from 'electron';
import { beforeEach, expect, test, vi } from 'vitest';

import { CoworkIpcChannel } from '../../shared/cowork/constants';
import { DesktopStopAction, DesktopStopStage } from '../../shared/cowork/desktopStop';
import type { CoworkStore } from '../coworkStore';
import type { DshBootstrap } from '../libs/dsh/dshBootstrap';
import type { DshHostStatus } from '../libs/dsh/dshHostManager';
import { matchesStopTarget, registerDesktopStop } from './desktopStop';

const mocks = vi.hoisted(() => ({ handle: vi.fn(), showMessageBox: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle }, dialog: { showMessageBox: mocks.showMessageBox } }));

beforeEach(() => { vi.clearAllMocks(); });

function setup() {
  const sender = {} as WebContents;
  const run = { runId: 'current' };
  const owner = { userId: 'alice', scopeKey: 'personal' };
  const remote = {
    run: () => run,
    assertActor: (id: string) => { if (id === 'private') throw new Error('Another account'); },
  };
  const getSession = vi.fn((id: string) => ({ title: id + ' title' }));
  const store = {
    remote, getSession,
    getLatestUserMessage: () => ({ id: 'last', metadata: { remoteRunId: 'current' } }),
  } as unknown as CoworkStore;
  const tasks = ['visible', 'private'];
  const stopHost = vi.fn();
  const bootstrap = {
    runtimeAdapter: {
      describeDesktopStop: () => ({ runId: run.runId, pending: true, canRestart: true }),
      desktopRestartTargets: () => tasks,
    },
    hostManager: {
      hasPendingBridgeCalls: () => false, isStopping: () => false, isReady: () => true,
      getStatus: (): Pick<DshHostStatus, 'pid' | 'startedAt'> => ({ pid: null, startedAt: null }),
      pluginRecovery: { exclusive: (work: () => unknown) => work() },
    },
    isBootstrapInProgress: () => false,
    restart: async ({ beforeStop }: { beforeStop: () => Promise<unknown> }) => {
      await beforeStop();
      stopHost();
    },
  } as unknown as DshBootstrap;
  let epoch = '1';
  const canAccessStore = vi.fn(() => true);
  const getStore = vi.fn(() => store);
  const pause = vi.fn();
  const stopDesktopSession = vi.fn(async () => false);
  registerDesktopStop({
    canAccessStore, store: getStore, bootstrap: () => bootstrap, owner: () => owner,
    runtime: () => ({ isSessionActive: () => true, stopSession: vi.fn(), stopDesktopSession }),
    epoch: () => epoch, sender: () => sender, pause,
  });
  const handler = (channel: string) => mocks.handle.mock.calls.find(([name]) => name === channel)![1];
  const stop = handler(CoworkIpcChannel.StopSession);
  const control = handler(CoworkIpcChannel.DesktopStopControl);
  const restart = (source = sender) => control({ sender: source }, {
    sessionId: 'visible', action: DesktopStopAction.Restart, runId: run.runId,
  });
  return { stop, sender, stopDesktopSession, pause, store, run, stopHost, restart, tasks, getSession, canAccessStore, getStore,
    changeAccount: () => { epoch = '2'; } };
}

test('late stop requests and status polls never look up a run during teardown', async () => {
  const f = setup();
  f.canAccessStore.mockReturnValue(false);
  expect(await f.stop({ sender: f.sender }, 'visible', { runId: f.run.runId })).toEqual({ success: false });
  expect(await f.restart()).toEqual({});
  expect(f.getStore).not.toHaveBeenCalled();
  expect(f.pause).not.toHaveBeenCalled();
  expect(f.stopDesktopSession).not.toHaveBeenCalled();
});

test('quit during a restart prompt prevents rechecking the closed store or restarting the host', async () => {
  const f = setup();
  mocks.showMessageBox.mockImplementationOnce(() => {
    f.canAccessStore.mockReturnValue(false);
    f.getStore.mockClear();
    return { response: 1 };
  });
  expect(await f.restart()).toMatchObject({ stage: DesktopStopStage.RestartFailed });
  expect(f.getStore).not.toHaveBeenCalled();
  expect(f.stopHost).not.toHaveBeenCalled();
});

test('main composer must identify the displayed run before pausing follow-ups', async () => {
  const { stop, sender, stopDesktopSession, pause, store, run } = setup();
  expect(await stop({ sender }, 'visible')).toMatchObject({ stale: true });
  expect(await stop({ sender }, 'visible', { runId: 'previous' })).toMatchObject({ stale: true });
  expect(stopDesktopSession).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(matchesStopTarget(store, 'visible', { userMessageId: 'last' })).toBe(true);
  run.runId = 'successor';
  expect(matchesStopTarget(store, 'visible', { userMessageId: 'last' })).toBe(false);
  expect(await stop({ sender }, 'visible', { runId: run.runId })).toEqual({ success: true, pending: true });
  expect(stopDesktopSession).toHaveBeenCalledOnce();
  expect(pause).toHaveBeenCalledExactlyOnceWith('visible');
});

test('restart confirmation excludes other accounts and defaults to staying on the current service', async () => {
  const { restart, stopHost, getSession } = setup();
  expect(await restart({} as WebContents)).toEqual({});
  expect(mocks.showMessageBox).not.toHaveBeenCalled();
  mocks.showMessageBox.mockResolvedValueOnce({ response: 0 });
  await restart();
  const [prompt] = mocks.showMessageBox.mock.calls[0];
  expect(prompt).toMatchObject({ defaultId: 0, cancelId: 0 });
  expect(prompt.detail).toContain('visible title');
  expect(prompt.detail).not.toContain('private title');
  expect(getSession).not.toHaveBeenCalledWith('private', 0);
  expect(stopHost).not.toHaveBeenCalled();
});

test('confirmation cannot authorize a different task set or a different account', async () => {
  const { restart, stopHost, tasks, changeAccount } = setup();
  mocks.showMessageBox.mockImplementationOnce(() => { tasks.push('new task'); return { response: 1 }; })
    .mockImplementationOnce(() => { changeAccount(); return { response: 1 }; });
  expect(await restart()).toMatchObject({ stage: DesktopStopStage.RestartFailed });
  expect(await restart()).toMatchObject({ stage: DesktopStopStage.RestartFailed });
  expect(stopHost).not.toHaveBeenCalled();
});
