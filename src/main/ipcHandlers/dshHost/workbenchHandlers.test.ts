import type { BrowserWindow } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { PluginToolId, PluginToolMode, WorkbenchIpc, WorkbenchModelSource } from '../../../shared/dshEngine/workbench';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import { registerWorkbenchHandlers } from './workbenchHandlers';

const { handlers, register } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const register = (channel: string, handle: (...args: unknown[]) => unknown) => handlers.set(channel, handle);
  return { handlers, register };
});
vi.mock('electron', () => ({ ipcMain: { handle: register, on: register } }));

function fixture() {
  const target = { viewId: 'dea6e2ed-432d-49fc-9564-31cd8c8f34f2', coworkSessionId: 'local', top: 48 };
  const webContents = { mainFrame: {} };
  const owner = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const state = {
    alive: true, current: true, allowed: true, excluded: false, internal: false,
    url: 'http://127.0.0.1:3100/', id: 'native', forward: 'native', reverse: 'local',
  };
  const listCommands = vi.fn(async () => [{ name: 'game-studio', description: 'internal' }]);
  const callOps = vi.fn();
  const host = {
    hostManager: { getClient: () => ({ listCommands, callOps }), isReady: () => state.alive, getAuthenticatedWebUrl: () => state.url },
    localDshBindingStore: {
      isExcludedSession: () => state.excluded,
      getByCoworkSessionId: () => ({ dshSessionId: state.forward }),
      getByDshSessionId: () => ({ coworkSessionId: state.reverse }),
    },
    runtimeAdapter: {
      isInternalDshSession: () => state.internal,
      resolveExistingDshSessionId: (id: string) => id === 'local' ? state.id : null,
    },
    workbench: {
      open: vi.fn().mockResolvedValue({ ok: true }), resize: vi.fn(), hide: vi.fn(), detach: vi.fn(() => true),
      mountedSession: (id: string) => id === target.viewId && state.current ? state.id : null,
    },
    sessionExtensionRegistry: {
      hasKnownRightSidebarTab: vi.fn((tabId: string) => tabId === '@pkg/shelf'),
    },
  };
  registerWorkbenchHandlers({
    getWindow: () => owner,
    captureAccount: () => () => state.current,
    canView: () => state.allowed,
    getBootstrap: () => host as unknown as DshBootstrap,
  });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(...args);
  const open = () => invoke(WorkbenchIpc.Open, event, target);
  return { state, event, owner, target, callOps, listCommands, workbench: host.workbench, invoke, open };
}

describe('workbench IPC', () => {
  test('only returns a recognized route category for the current view', async () => {
    const f = fixture();
    const read = () => f.invoke(WorkbenchIpc.ModelSource, f.event, f.target.viewId);
    f.callOps.mockResolvedValueOnce(WorkbenchModelSource.Plan).mockResolvedValueOnce({ private: 'details' });
    expect(await read()).toBe(WorkbenchModelSource.Plan);
    expect(await read()).toBe(WorkbenchModelSource.Unknown);
    f.state.current = false;
    expect(await read()).toBe(WorkbenchModelSource.Unknown);
    expect(f.callOps).toHaveBeenCalledTimes(2);
  });

  test('binds visibility to the mounted session and drops stale or untrusted responses', async () => {
    const f = fixture();
    const choice = { id: PluginToolId.Game, mode: PluginToolMode.Always, open: true };
    f.callOps.mockResolvedValue([{ ...choice, internal: 'private' }]);
    const change = () => f.invoke(WorkbenchIpc.ToolGroups, f.event, f.target.viewId, choice.id, choice.mode);
    expect(await f.invoke(WorkbenchIpc.ToolGroups, {}, f.target.viewId)).toBeNull();
    expect(await f.invoke(WorkbenchIpc.ToolGroups, f.event, 'other')).toBeNull();
    expect(await f.invoke(WorkbenchIpc.ToolGroups, f.event, f.target.viewId, 'unreviewed', choice.mode)).toBeNull();
    expect(f.callOps).not.toHaveBeenCalled();
    expect(await change()).toEqual([choice]);
    expect(f.callOps).toHaveBeenCalledWith(DshOpsAction.PluginToolChoices,
      { sessionId: f.state.id, id: choice.id, mode: choice.mode }, expect.any(AbortSignal));
    const inFlight = change();
    f.state.current = false;
    expect(await inFlight).toBeNull();
  });

  test('resolves both ids and the URL locally and revalidates the account and binding throughout navigation', async () => {
    const f = fixture();
    expect(await f.open()).toEqual({ ok: true });
    const [owner, url, request, native, current] = f.workbench.open.mock.calls[0];
    expect([owner, url, request, native]).toEqual([f.owner, f.state.url, f.target, 'native']);
    expect(current()).toBe(true);
    f.state.current = false;
    expect(current()).toBe(false);
    f.state.current = true;
    f.state.forward = 'changed';
    expect(current()).toBe(false);
    f.state.forward = 'native';
    f.state.url = 'http://127.0.0.1:3101/';
    expect(current()).toBe(false);
  });

  test('looks up commands for the confirmed view only and drops replies after account changes', async () => {
    const f = fixture();
    expect(await f.invoke(WorkbenchIpc.Commands, f.event, 'another')).toBeNull();
    expect(f.listCommands).not.toHaveBeenCalled();
    expect(await f.invoke(WorkbenchIpc.Commands, f.event, f.target.viewId)).toEqual(['/game-studio']);
    expect(f.listCommands).toHaveBeenCalledWith(f.state.id, expect.any(AbortSignal));
    const stale = f.invoke(WorkbenchIpc.Commands, f.event, f.target.viewId);
    f.state.current = false;
    expect(await stale).toBeNull();
  });

  test.each([
    { current: false }, { allowed: false }, { alive: false }, { id: '' }, { forward: 'other' },
    { reverse: 'other' }, { internal: true }, { excluded: true }, { url: '' },
  ])('denies invalid local state %o', async patch => {
    const f = fixture();
    Object.assign(f.state, patch);
    expect(await f.open()).toEqual({ ok: false });
    expect(f.workbench.open).not.toHaveBeenCalled();
  });

  test('rejects subframes, other windows, malformed requests and renderer-provided native sessions', async () => {
    const f = fixture();
    for (const event of [{ ...f.event, senderFrame: {} }, { ...f.event, sender: {} }]) {
      expect(await f.invoke(WorkbenchIpc.Open, event, f.target)).toEqual({ ok: false });
      f.invoke(WorkbenchIpc.Hide, event, f.target.viewId);
      f.invoke(WorkbenchIpc.Resize, event, f.target.viewId, 15);
      expect(f.invoke(WorkbenchIpc.Detach, event, f.target.viewId)).toBe(false);
    }
    expect(f.workbench.hide).not.toHaveBeenCalled();
    expect(f.workbench.resize).not.toHaveBeenCalled();
    expect(f.workbench.detach).not.toHaveBeenCalled();
    for (const value of [null, { ...f.target, coworkSessionId: 'native', url: f.state.url }]) {
      expect(await f.invoke(WorkbenchIpc.Open, f.event, value)).toEqual({ ok: false });
    }
    expect(f.workbench.open).not.toHaveBeenCalled();
  });

  test('authorizes cold initial tabId only when recognized by sessionExtensionRegistry', async () => {
    const f = fixture();
    await f.invoke(WorkbenchIpc.Open, f.event, { ...f.target, tabId: '@pkg/shelf' });
    expect(f.workbench.open.mock.lastCall?.[5]).toEqual({ allowInitialTab: true });

    await f.invoke(WorkbenchIpc.Open, f.event, { ...f.target, tabId: '@pkg/unknown' });
    expect(f.workbench.open.mock.lastCall?.[5]).toBeUndefined();
  });
});
