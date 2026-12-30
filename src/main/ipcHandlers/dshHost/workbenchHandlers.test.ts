import type { BrowserWindow } from 'electron';
import { describe, expect, test, vi } from 'vitest';

import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { PluginToolId, PluginToolMode, PreviewCoverAction, WorkbenchIpc, WorkbenchModelSource } from '../../../shared/dshEngine/workbench';
import type { CoworkStore } from '../../coworkStore';
import type { DshBootstrap } from '../../libs/dsh/dshBootstrap';
import { WorkbenchOutcome } from '../../libs/dsh/workbenchDiagnostics';
import { registerWorkbenchHandlers } from './workbenchHandlers';

const { handlers, register } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const register = (channel: string, handle: (...args: unknown[]) => unknown) => handlers.set(channel, handle);
  return { handlers, register };
});
vi.mock('electron', () => ({ ipcMain: { handle: register, on: register } }));

function fixture(previewStore?: () => CoworkStore | null) {
  const target = { viewId: 'dea6e2ed-432d-49fc-9564-31cd8c8f34f2', coworkSessionId: 'local', top: 48 };
  const webContents = { mainFrame: {}, send: vi.fn() };
  const owner = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const state = {
    alive: true, current: true, allowed: true, excluded: false, internal: false,
    url: 'http://127.0.0.1:3100/', id: 'native', forward: 'native', reverse: 'local',
  };
  const listCommands = vi.fn(async () => [{ name: 'game-studio', description: 'internal' }]);
  const callOps = vi.fn();
  const host = {
    ensurePluginCatalog: vi.fn<(_owner: BrowserWindow, _url: string, current: () => boolean) => boolean>(() => true),
    previewWorkbench: {
      diagnostics: { record: vi.fn() },
      open: vi.fn().mockResolvedValue({ ok: true }),
      warm: vi.fn(() => true),
      releaseIdle: vi.fn(() => true),
      commitPreview: vi.fn(),
      followSubmission: vi.fn(),
      sendTurnMeta: vi.fn(),
      openPreviewTab: vi.fn(async () => true),
      hide: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
      cover: vi.fn(),
    },
    hostManager: { getClient: () => ({ listCommands, callOps }), isReady: () => state.alive, getAuthenticatedWebUrl: () => state.url },
    localDshBindingStore: {
      listCurrentPairs: () => new Map(),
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
  const preferences = vi.fn();
  const waitForAccount = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const { warmDefaultWorkbench: warmDefault, ensurePluginCatalog } = registerWorkbenchHandlers({
    rollout: {
      preferences,
      canReadPluginCatalog: () => state.allowed,
      capture: () => ({ current: () => state.current, allows: () => true }),
    },
    submit: vi.fn(),
    previewStore,
    waitForAccount,
    getWindow: () => owner,
    captureAccount: () => () => state.current,
    canView: () => state.allowed,
    getBootstrap: () => host as unknown as DshBootstrap,
  });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(...args);
  const open = () => invoke(WorkbenchIpc.Open, event, target);
  return { state, event, owner, target, callOps, listCommands, workbench: host.workbench, preview: host.previewWorkbench,
    invoke, open, preferences, warmDefault, waitForAccount, ensurePluginCatalog, discover: host.ensurePluginCatalog };
}

describe('workbench IPC', () => {
  test('waits for the current account before reading its workbench preferences and rejects a stale account or frame', async () => {
    let ready = false;
    const f = fixture(() => ready ? {} as CoworkStore : null);
    f.preferences.mockReturnValue({ scope: 'alice', office: [] });
    const read = () => f.invoke(WorkbenchIpc.Preferences, f.event);
    const gate = Promise.withResolvers<void>();
    f.waitForAccount.mockReturnValueOnce(gate.promise);
    const pending = read();
    expect(f.preferences).not.toHaveBeenCalled();
    ready = true;
    gate.resolve();
    expect(await pending).toEqual({ scope: 'alice', office: [] });
    const stale = read();
    f.state.current = false;
    expect(await stale).toBeNull();
    f.state.current = true;
    const navigated = read();
    f.event.senderFrame = {};
    expect(await navigated).toBeNull();
    f.event.senderFrame = f.event.sender.mainFrame;
    f.waitForAccount.mockRejectedValueOnce(new Error('sync failed'));
    expect(await read()).toBeNull();
    expect(f.preferences).toHaveBeenCalledTimes(1);
  });

  test('only writes Office preferences from the trusted desktop frame without closing its preview', () => {
    const f = fixture(() => ({} as CoworkStore));
    const update = { scope: 'alice', office: [] };
    f.preferences.mockReturnValue(update);
    const save = (event: unknown) => f.invoke(WorkbenchIpc.UpdatePreferences, event, update);
    expect(save({ ...f.event, senderFrame: {} })).toBeNull();
    expect(save({ ...f.event, sender: {} })).toBeNull();
    expect(f.preferences).not.toHaveBeenCalled();
    expect(save(f.event)).toEqual(update);
    expect(f.preferences).toHaveBeenCalledExactlyOnceWith(update);
    expect(f.preview.dispose).not.toHaveBeenCalled();
  });

  test('accepts layout confirmation only from the desktop main frame', () => {
    const f = fixture();
    f.invoke(WorkbenchIpc.CommitPreview, { ...f.event, senderFrame: {} }, f.target.viewId);
    f.invoke(WorkbenchIpc.CommitPreview, { ...f.event, sender: {} }, f.target.viewId);
    f.invoke(WorkbenchIpc.CommitPreview, f.event, {});
    expect(f.preview.commitPreview).not.toHaveBeenCalled();
    f.invoke(WorkbenchIpc.CommitPreview, f.event, f.target.viewId);
    expect(f.preview.commitPreview).toHaveBeenCalledExactlyOnceWith(f.owner, f.target.viewId);
  });

  test('only the desktop main frame can announce a submission', () => {
    const f = fixture();
    const submit = (event: unknown, viewId: unknown) => f.invoke(WorkbenchIpc.PreviewSubmitted, event, viewId);
    submit({ ...f.event, senderFrame: {} }, f.target.viewId);
    submit({ ...f.event, sender: {} }, f.target.viewId);
    submit(f.event, 42);
    expect(f.preview.followSubmission).not.toHaveBeenCalled();
    submit(f.event, f.target.viewId);
    expect(f.preview.followSubmission).toHaveBeenCalledExactlyOnceWith(f.owner, f.target.viewId);
  });

  test('only the desktop main frame can request a plugin page by view and provider id', async () => {
    const f = fixture();
    const open = (event: unknown, id: unknown) => f.invoke(WorkbenchIpc.OpenPreviewTab, event, f.target.viewId, id);
    expect(await open({ ...f.event, senderFrame: {} }, 'plugin')).toBe(false);
    expect(await open(f.event, { id: 'plugin' })).toBe(false);
    expect(f.preview.openPreviewTab).not.toHaveBeenCalled();
    expect(await open(f.event, 'plugin')).toBe(true);
    expect(f.preview.openPreviewTab).toHaveBeenCalledExactlyOnceWith(f.target.viewId, 'plugin');
  });

  test('isolates catalog discovery from preview grants and rechecks the account and Host', () => {
    const store = {} as CoworkStore;
    const f = fixture(() => store);
    expect(f.ensurePluginCatalog()).toBe(true);
    expect(f.preview.warm).not.toHaveBeenCalled();
    expect(f.preferences).not.toHaveBeenCalled();
    const [, , current] = f.discover.mock.calls[0];
    expect(current()).toBe(true);
    f.state.url = 'http://127.0.0.1:3101/';
    expect(current()).toBe(false);
    f.state.current = false;
    expect(f.ensurePluginCatalog()).toBe(false);
    f.state.current = true;
    f.state.allowed = false;
    expect(f.ensurePluginCatalog()).toBe(false);
    expect(f.discover).toHaveBeenCalledTimes(1);
    expect(fixture().ensurePluginCatalog()).toBe(false);
  });

  test('only the main frame can release the idle preview of its own window', async () => {
    const f = fixture();
    const release = (event: unknown) => f.invoke(WorkbenchIpc.ReleaseIdlePreview, event);
    expect(await release({})).toBe(false);
    expect(await release({ ...f.event, senderFrame: {} })).toBe(false);
    expect(f.preview.releaseIdle).not.toHaveBeenCalled();
    expect(await release(f.event)).toBe(true);
    expect(f.preview.releaseIdle).toHaveBeenCalledExactlyOnceWith(f.owner);
  });

  test('startup prewarming respects access, Host readiness and account changes', () => {
    const store = {} as CoworkStore;
    const f = fixture(() => store);
    expect(f.warmDefault()).toBe(false);
    f.preferences.mockReturnValue({ scope: 'alice', office: [] });
    f.state.alive = false;
    expect(f.warmDefault()).toBe(false);
    expect(f.preview.warm).not.toHaveBeenCalled();
    expect(f.event.sender.send).not.toHaveBeenCalled();
    f.state.alive = true;
    expect(f.warmDefault()).toBe(true);
    expect(f.event.sender.send).toHaveBeenCalledWith(WorkbenchIpc.PreviewWarmed);
    expect(f.preview.warm).toHaveBeenCalledOnce();
    const current = vi.mocked(f.preview.warm).mock.calls.at(0) as unknown as [BrowserWindow, string, () => boolean];
    expect(current[2]()).toBe(true);
    f.state.current = false;
    expect(current[2]()).toBe(false);
  });
  test('blocks command discovery and execution outside the trusted desktop surface', async () => {
    const f = fixture();
    for (const sender of [{}, { ...f.event, senderFrame: {} }, f.event]) {
      expect(await f.invoke(WorkbenchIpc.ListPreviewCommands, sender, f.target)).toBeNull();
      expect(await f.invoke(WorkbenchIpc.RunPreviewCommand, sender, f.target, '/game-studio')).toEqual({ ok: false });
    }
    expect(f.listCommands).not.toHaveBeenCalled();
  });

  test('only lets the trusted product window cover the preview for a composer menu', () => {
    const f = fixture();
    const cover = (event: unknown, value: unknown) => f.invoke(WorkbenchIpc.CoverPreview, event, f.target.viewId, value);
    expect(cover({}, true)).toBeNull();
    expect(cover({ ...f.event, senderFrame: {} }, true)).toBeNull();
    expect(cover(f.event, 'true')).toBeNull();
    expect(cover(f.event, 'invalid')).toBeNull();
    expect(f.preview.cover).not.toHaveBeenCalled();
    cover(f.event, true);
    expect(f.preview.cover).toHaveBeenCalledWith(f.target.viewId, true);
    cover(f.event, PreviewCoverAction.Capture);
    expect(f.preview.cover).toHaveBeenLastCalledWith(f.target.viewId, PreviewCoverAction.Capture);
    cover(f.event, PreviewCoverAction.Hide);
    expect(f.preview.cover).toHaveBeenLastCalledWith(f.target.viewId, PreviewCoverAction.Hide);
    cover(f.event, PreviewCoverAction.Show);
    expect(f.preview.cover).toHaveBeenLastCalledWith(f.target.viewId, PreviewCoverAction.Show);
  });

  test('only opens the preview for the current desktop frame and an eligible local account', async () => {
    const store = {
      remoteCreationOwner: () => null, getVisibleSidebarSession: () => null,
    } as unknown as CoworkStore;
    let enabled = false;
    const f = fixture(() => enabled ? store : null);
    const request = { viewId: f.target.viewId, top: 0, left: 260, bottom: 0, nativeInput: true, language: 'zh', dark: false };
    expect(await f.invoke(WorkbenchIpc.Preview, f.event, request)).toEqual({ ok: false });
    enabled = true;
    expect(await f.invoke(WorkbenchIpc.Preview, { ...f.event, senderFrame: {} }, request)).toEqual({ ok: false });
    expect(await f.invoke(WorkbenchIpc.Preview, f.event, { ...request, currentSessionId: 'legacy' }))
      .toEqual({ ok: true, useOriginal: true });
    expect(f.preview.open).not.toHaveBeenCalled();
    expect(f.preview.diagnostics.record).toHaveBeenCalledExactlyOnceWith(WorkbenchOutcome.NoBinding);
    f.state.alive = false;
    expect(await f.invoke(WorkbenchIpc.Preview, f.event, request)).toEqual({ ok: false });
    expect(f.preview.diagnostics.record).toHaveBeenLastCalledWith(WorkbenchOutcome.AccessChanged);
    f.state.alive = true;
    expect(await f.invoke(WorkbenchIpc.Preview, f.event, request)).toEqual({ ok: true });
    expect(f.workbench.open).not.toHaveBeenCalled();
    const [, , , sessionId, current] = f.preview.open.mock.calls[0];
    expect(sessionId).toBe('');
    expect(current()).toBe(true);
    f.state.current = false;
    expect(current()).toBe(false);
    f.invoke(WorkbenchIpc.ClosePreview, f.event);
    expect(f.preview.dispose).toHaveBeenCalledOnce();
  });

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

  test('pre-warms the preview and forwards turn metadata only for the trusted desktop frame', () => {
    const store = { remoteCreationOwner: () => null, getVisibleSidebarSession: () => null } as unknown as CoworkStore;
    let enabled = false;
    const f = fixture(() => enabled ? store : null);
    expect(f.invoke(WorkbenchIpc.WarmPreview, f.event)).toBe(false);
    enabled = true;
    expect(f.invoke(WorkbenchIpc.WarmPreview, { ...f.event, senderFrame: {} })).toBe(false);
    expect(f.invoke(WorkbenchIpc.WarmPreview, f.event)).toBe(true);
    expect(f.preview.warm).toHaveBeenCalledOnce();

    const payload = { sessionId: 'local', speechMessageId: null, speechStatus: 'idle', isLoggedIn: true, turns: [] };
    f.invoke(WorkbenchIpc.PreviewTurnMeta, { ...f.event, senderFrame: {} }, f.target.viewId, payload);
    f.invoke(WorkbenchIpc.PreviewTurnMeta, f.event, 123, payload);
    expect(f.preview.sendTurnMeta).not.toHaveBeenCalled();
    f.invoke(WorkbenchIpc.PreviewTurnMeta, f.event, f.target.viewId, payload);
    expect(f.preview.sendTurnMeta).toHaveBeenCalledWith(f.target.viewId, payload);
  });
});
