import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { BrowserWindow, ipcMain } from 'electron';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AgentAccessErrorCode, AgentId, AgentIpcChannel } from '../../../shared/agent/constants';
import { AgentDraftErrorCode, AgentDraftMode } from '../../../shared/agent/draft';
import { ExpertFixtureId } from '../../../shared/agent/expertCatalogFixture';
import { ModelThinkingLevel } from '../../../shared/providers/modelThinking';
import { AgentAccessError, withTrustedAgentWrite } from '../../agentOwnership';
import { type AgentHandlerDeps, notifyAgentsChanged, registerAgentHandlers } from './handlers';

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn() },
  ipcMain: { handle: vi.fn() },
}));

let stateDir: string;
const resolveAgentWorkspacePath = (agentId: string) => path.join(stateDir, `workspace-${agentId}`);
const readPersonaFile = (agentId: string, filename: string) =>
  fs.readFileSync(path.join(resolveAgentWorkspacePath(agentId), filename), 'utf8');
const writePersonaFile = (agentId: string, filename: string, content: string) => {
  fs.mkdirSync(resolveAgentWorkspacePath(agentId), { recursive: true });
  fs.writeFileSync(path.join(resolveAgentWorkspacePath(agentId), filename), content, 'utf8');
};

beforeEach(() => {
  vi.clearAllMocks();
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-agent-handlers-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function setup(
  syncOpenClawConfig: AgentHandlerDeps['syncOpenClawConfig'],
  agent: unknown = { id: ExpertFixtureId.Data },
  existingAgents: unknown[] = [],
) {
  const addPresetAgent = vi.fn().mockResolvedValue(agent);
  const assertCurrentOwner = vi.fn();
  const assertAgentAccess = vi.fn();
  const sender = { id: 1, isDestroyed: () => false, send: vi.fn() };
  const resolveDefaultAgentModelRef = vi.fn(() => 'provider/model');
  const otherWindowSend = vi.fn();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
    { isDestroyed: () => false, webContents: sender },
    { isDestroyed: () => false, webContents: { id: 2, isDestroyed: () => false, send: otherWindowSend } },
  ] as unknown as BrowserWindow[]);
  registerAgentHandlers({
    getAgentManager: () => ({ addPresetAgent, listAgents: () => existingAgents, captureOwner: () => null, assertCurrentOwner, assertAgentAccess }),
    resolveAgentWorkspacePath,
    resolveDefaultAgentModelRef,
    syncOpenClawConfig,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.AddPreset)![1];
  return {
    invoke: (selection?: unknown) => handler({ sender } as unknown as Electron.IpcMainInvokeEvent, ExpertFixtureId.Data, selection),
    addPresetAgent,
    assertCurrentOwner,
    assertAgentAccess,
    resolveDefaultAgentModelRef,
    otherWindowSend,
    senderSend: sender.send,
  };
}

test('a catalog update or pending upgrade from an earlier account epoch cannot be reused', async () => {
  let epoch = 1;
  let release!: () => void;
  const catalog = new Promise<void>(resolve => { release = resolve; });
  const manager = {
    getAgent: () => ({ id: 'expert', presetId: 'preset' }),
    captureOwner: () => null, assertCurrentOwner: vi.fn(), assertAgentAccess: vi.fn(),
    getExpertCatalog: vi.fn(async () => { await catalog; return { experts: [{ id: 'preset', revision: 2 }] }; }),
  };
  const dismissPresetUpdate = vi.fn();
  registerAgentHandlers({
    captureAccount: () => { const original = epoch; return () => original === epoch; },
    getAgentManager: () => manager, getCoworkStore: () => ({ dismissPresetUpdate }),
  } as unknown as AgentHandlerDeps);
  const invoke = (channel: string) => vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)![1](
    {} as Electron.IpcMainInvokeEvent, 'expert', 2);
  const dismiss = invoke(AgentIpcChannel.DismissPresetUpdate);
  const upgrade = invoke(AgentIpcChannel.UpgradePreset);
  epoch++;
  await expect(invoke(AgentIpcChannel.UpgradePreset)).rejects.toMatchObject({ code: AgentAccessErrorCode.AccountChanged });
  release();
  await expect(dismiss).rejects.toMatchObject({ code: AgentAccessErrorCode.AccountChanged });
  await expect(upgrade).rejects.toMatchObject({ code: AgentAccessErrorCode.AccountChanged });
  expect(dismissPresetUpdate).not.toHaveBeenCalled();
  expect(manager.getExpertCatalog).toHaveBeenCalledTimes(2);
});

test('summon uses the renderer new-task selection instead of re-resolving a global custom model', async () => {
  const { invoke, addPresetAgent, resolveDefaultAgentModelRef } = setup(vi.fn().mockResolvedValue({ success: true }));
  expect(await invoke({ model: 'lobsterai-server/yd-fast', thinkingLevel: ModelThinkingLevel.High })).toMatchObject({ success: true });
  expect(addPresetAgent).toHaveBeenCalledExactlyOnceWith(ExpertFixtureId.Data, 'lobsterai-server/yd-fast', ModelThinkingLevel.High);
  expect(resolveDefaultAgentModelRef).not.toHaveBeenCalled();
});

test('an explicitly empty new-task selection is not replaced with a global custom default', async () => {
  const { invoke, addPresetAgent, resolveDefaultAgentModelRef } = setup(vi.fn().mockResolvedValue({ success: true }));
  await invoke({ model: '', thinkingLevel: '' });
  expect(addPresetAgent).toHaveBeenCalledExactlyOnceWith(ExpertFixtureId.Data, '', '');
  expect(resolveDefaultAgentModelRef).not.toHaveBeenCalled();
});

test('invalid model selection fails before saving an expert or synchronizing OpenClaw', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sync = vi.fn();
  const { invoke, addPresetAgent } = setup(sync);
  expect(await invoke({ model: 123 })).toMatchObject({ success: false });
  expect(await invoke({ model: 'provider/model', thinkingLevel: 'invalid' })).toMatchObject({ success: false });
  expect(addPresetAgent).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
  errorLog.mockRestore();
});

test('summon waits for OpenClaw synchronization before reporting success and notifying other windows', async () => {
  let resolveSync!: (result: { success: boolean; changed: boolean }) => void;
  const sync = vi.fn(() => new Promise<{ success: boolean; changed: boolean }>(resolve => { resolveSync = resolve; }));
  const { invoke, otherWindowSend, senderSend } = setup(sync);
  let settled = false;
  const result = invoke().then(value => { settled = true; return value; });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(otherWindowSend).not.toHaveBeenCalled();
  resolveSync({ success: true, changed: true });
  expect(await result).toEqual({ success: true, agent: { id: ExpertFixtureId.Data } });
  expect(otherWindowSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
  expect(senderSend).not.toHaveBeenCalled();
});

test('sync failure is reported and a retry can finish preparation', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sync = vi.fn().mockResolvedValueOnce({ success: false, changed: false, error: 'Gateway unavailable' })
    .mockResolvedValueOnce({ success: true, changed: true });
  const { invoke, otherWindowSend } = setup(sync);
  expect(await invoke()).toMatchObject({ success: false, error: 'Gateway unavailable' });
  expect(errorLog).toHaveBeenCalledWith('[Agents] Failed to prepare preset agent:',
    expect.objectContaining({ presetId: ExpertFixtureId.Data, durationMs: expect.any(Number) }),
    expect.objectContaining({ message: 'Gateway unavailable' }));
  expect(otherWindowSend).not.toHaveBeenCalled();
  expect(await invoke()).toMatchObject({ success: true });
  expect(otherWindowSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
  errorLog.mockRestore();
});

test('unknown presets do not trigger synchronization or claim success', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sync = vi.fn();
  const { invoke, otherWindowSend } = setup(sync, null);
  expect(await invoke()).toMatchObject({ success: false });
  expect(sync).not.toHaveBeenCalled();
  expect(otherWindowSend).not.toHaveBeenCalled();
  expect(errorLog).toHaveBeenCalledWith('[Agents] Failed to prepare preset agent:',
    expect.objectContaining({ presetId: ExpertFixtureId.Data }),
    expect.objectContaining({ message: `Preset agent not found: ${ExpertFixtureId.Data}` }));
});

test('preparation exceptions keep their original error and stack in local logs without analytics', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sync = vi.fn();
  const { invoke, addPresetAgent, otherWindowSend } = setup(sync);
  const error = Object.assign(new Error('SQLITE_ERROR: no such column: icon_customized'), { code: 'SQLITE_ERROR' });
  addPresetAgent.mockRejectedValueOnce(error);

  expect(await invoke()).toEqual({ success: false, error: error.message });
  expect(errorLog).toHaveBeenCalledExactlyOnceWith('[Agents] Failed to prepare preset agent:',
    expect.objectContaining({ presetId: ExpertFixtureId.Data, durationMs: expect.any(Number) }), error);
  expect(sync).not.toHaveBeenCalled();
  expect(otherWindowSend).not.toHaveBeenCalled();
});

test('installing a preset writes its persona over files left by a deleted agent with the same ID', async () => {
  writePersonaFile(ExpertFixtureId.Data, 'SOUL.md', 'deleted agent soul\n');
  const sync = vi.fn().mockResolvedValue({ success: true, changed: true });
  const { invoke } = setup(sync, { id: ExpertFixtureId.Data, systemPrompt: 'Preset soul', identity: 'Preset identity' });

  expect(await invoke()).toMatchObject({ success: true });
  expect(readPersonaFile(ExpertFixtureId.Data, 'SOUL.md')).toBe('Preset soul\n');
  expect(readPersonaFile(ExpertFixtureId.Data, 'IDENTITY.md')).toBe('Preset identity\n');
});

test('summoning an existing preset keeps the persona its workspace already has', async () => {
  writePersonaFile(ExpertFixtureId.Data, 'SOUL.md', 'soul edited by the agent\n');
  const existing = {
    id: ExpertFixtureId.Data,
    source: 'preset',
    presetId: ExpertFixtureId.Data,
    enabled: true,
    systemPrompt: 'Preset soul',
    identity: '',
  };
  const sync = vi.fn().mockResolvedValue({ success: true, changed: true });
  const { invoke } = setup(sync, existing, [existing]);

  expect(await invoke()).toMatchObject({ success: true });
  expect(readPersonaFile(ExpertFixtureId.Data, 'SOUL.md')).toBe('soul edited by the agent\n');
});

test('creating an agent writes its persona over files left by a deleted agent with the same ID', async () => {
  writePersonaFile('writer', 'SOUL.md', 'deleted agent soul\n');
  const sync = vi.fn().mockResolvedValue({ success: true, changed: true });
  const createAgent = vi.fn(() => ({ id: 'writer', systemPrompt: 'Writer soul', identity: '' }));
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
  registerAgentHandlers({
    getAgentManager: () => ({ createAgent }),
    resolveAgentWorkspacePath,
    resolveDefaultAgentModelRef: () => 'provider/model',
    syncOpenClawConfig: sync,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Create)![1];

  const result = await handler({ sender: { id: 1 } } as unknown as Electron.IpcMainInvokeEvent, { name: 'Writer' });

  expect(result).toMatchObject({ success: true });
  expect(readPersonaFile('writer', 'SOUL.md')).toBe('Writer soul\n');
  expect(readPersonaFile('writer', 'IDENTITY.md')).toBe('');
  expect(sync).toHaveBeenCalledExactlyOnceWith({ reason: 'agent-created' });
});

test('creation failures preserve their cause in logs and never publish a successful change', async () => {
  const failure = new Error('Agent identity cannot be reused');
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const sync = vi.fn();
  registerAgentHandlers({
    getAgentManager: () => ({ createAgent: () => { throw failure; } }),
    resolveDefaultAgentModelRef: () => 'provider/model',
    syncOpenClawConfig: sync,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Create)![1];
  expect(await handler({} as Electron.IpcMainInvokeEvent, { name: '111' })).toEqual({
    success: false, error: failure.message,
  });
  expect(errorLog).toHaveBeenCalledExactlyOnceWith('[Agents] Failed to create agent:', failure);
  expect(sync).not.toHaveBeenCalled();
  expect(BrowserWindow.getAllWindows).not.toHaveBeenCalled();
});

test('an account change during preset loading prevents synchronization and success', async () => {
  const sync = vi.fn();
  const { invoke, assertCurrentOwner, otherWindowSend } = setup(sync);
  assertCurrentOwner.mockImplementation(() => { throw new AgentAccessError(AgentAccessErrorCode.AccountChanged); });

  expect(await invoke()).toMatchObject({ success: false });
  expect(sync).not.toHaveBeenCalled();
  expect(otherWindowSend).not.toHaveBeenCalled();
});

test.each(['account', 'access'])('changed %s during config sync cannot return or broadcast a stale agent', async change => {
  let resolveSync!: (result: { success: boolean; changed: boolean }) => void;
  const sync = vi.fn(() => new Promise<{ success: boolean; changed: boolean }>(resolve => { resolveSync = resolve; }));
  const { invoke, assertCurrentOwner, assertAgentAccess, otherWindowSend } = setup(sync);
  const result = invoke();
  await Promise.resolve();
  const check = change === 'account' ? assertCurrentOwner : assertAgentAccess;
  check.mockImplementation(() => { throw new AgentAccessError(AgentAccessErrorCode.Unavailable); });
  resolveSync({ success: true, changed: true });

  expect(await result).toMatchObject({ success: false });
  expect(otherWindowSend).not.toHaveBeenCalled();
});

test.each([
  [AgentIpcChannel.Presets, 'getPresetAgents'],
  [AgentIpcChannel.PresetTemplates, 'getAllPresetAgents'],
  [AgentIpcChannel.ExpertCatalog, 'getExpertCatalog'],
])('%s reports asynchronous catalog failures through IPC', async (channel, method) => {
  registerAgentHandlers({
    getAgentManager: () => ({ [method]: vi.fn().mockRejectedValue(new Error('Catalog unavailable')) }),
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)![1];
  expect(await handler({} as Electron.IpcMainInvokeEvent)).toEqual({ success: false, error: 'Catalog unavailable' });
});

test('rejected Agent deletion never stops sessions, clears bindings or syncs configuration', async () => {
  const stopSession = vi.fn();
  const getIMGatewayManager = vi.fn();
  const syncOpenClawConfig = vi.fn();
  registerAgentHandlers({
    getAgentManager: () => ({ getAgent: () => ({ id: 'agent' }), deleteAgent: () => {
      throw new AgentAccessError(AgentAccessErrorCode.Busy);
    } }),
    getCoworkStore: () => ({ listSessionIdsByAgent: () => ['running-task'] }),
    getCoworkEngineRouter: () => ({ stopSession, isSessionActive: () => false }),
    getIMGatewayManager,
    syncOpenClawConfig,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Delete)![1];
  await expect(handler({} as Electron.IpcMainInvokeEvent, 'agent')).resolves.toMatchObject({ success: false });
  expect(stopSession).not.toHaveBeenCalled();
  expect(getIMGatewayManager).not.toHaveBeenCalled();
  expect(syncOpenClawConfig).not.toHaveBeenCalled();
});


test('active runtime evidence rejects deletion even when the persisted session is idle', async () => {
  vi.mocked(ipcMain.handle).mockClear();
  const deleteAgent = vi.fn();
  const stopSession = vi.fn();
  registerAgentHandlers({
    getAgentManager: () => ({ getAgent: () => ({ id: 'agent' }), deleteAgent }),
    getCoworkStore: () => ({ listSessionIdsByAgent: () => ['active-task'] }),
    getCoworkEngineRouter: () => ({ stopSession, isSessionActive: () => true }),
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Delete)![1];
  await expect(handler({} as Electron.IpcMainInvokeEvent, 'agent')).resolves.toMatchObject({ success: false });
  expect(deleteAgent).not.toHaveBeenCalled();
  expect(stopSession).not.toHaveBeenCalled();
});

test('commits an agent model and its legacy preference cleanup before notifying other windows', async () => {
  const db = new Database(':memory:');
  try {
    db.exec("CREATE TABLE choice(model TEXT, legacy INTEGER); INSERT INTO choice VALUES('plan/old', 1)");
    const read = () => db.prepare('SELECT model, legacy FROM choice').get() as { model: string; legacy: number };
    const getAgent = () => ({ id: AgentId.Main, model: read().model });
    const updateAgent = (_id: string, updates: { model: string }) => {
      db.prepare('UPDATE choice SET model = ?').run(updates.model);
      return getAgent();
    };
    const clearLegacyModelPreference = vi.fn(() => db.exec('UPDATE choice SET legacy = 0'))
      .mockImplementationOnce(() => { throw new Error('storage unavailable'); });
    const send = vi.fn();
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      { isDestroyed: () => false, webContents: { id: 2, send } },
    ] as unknown as BrowserWindow[]);
    registerAgentHandlers({
      getAgentManager: () => ({ getAgent, updateAgent }),
      getCoworkStore: () => ({ agentOwnership: { transaction: (work: () => unknown) => withTrustedAgentWrite(db, work) } }),
      clearLegacyModelPreference,
      syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true }),
    } as unknown as AgentHandlerDeps);
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Update)![1];
    const event = { sender: { id: 1 } } as unknown as Electron.IpcMainInvokeEvent;
    const save = () => handler(event, AgentId.Main, { model: 'custom/new' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(save()).resolves.toMatchObject({ success: false });
    expect(read()).toEqual({ model: 'plan/old', legacy: 1 });
    expect(send).not.toHaveBeenCalled();
    await expect(save()).resolves.toMatchObject({ success: true });
    expect(read()).toEqual({ model: 'custom/new', legacy: 0 });
    expect(send).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed, AgentId.Main);
  } finally {
    db.close();
  }
});

test('working directory change hot-reloads OpenClaw config without restarting the gateway', async () => {
  const sync = vi.fn().mockResolvedValue({ success: true, changed: true });
  const refreshImSessionWorkingDirectoriesForAgent = vi.fn().mockReturnValue(0);
  const updateAgent = vi.fn((id: string, updates: { workingDirectory?: string }) => ({ id, ...updates }));
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
  registerAgentHandlers({
    getAgentManager: () => ({ getAgent: () => ({ id: 'main', workingDirectory: '/repo/old' }), updateAgent }),
    refreshImSessionWorkingDirectoriesForAgent,
    syncOpenClawConfig: sync,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Update)![1];
  const result = await handler({ sender: { id: 1 } } as unknown as Electron.IpcMainInvokeEvent, 'main', { workingDirectory: '/repo/new' });
  expect(result).toMatchObject({ success: true });
  expect(refreshImSessionWorkingDirectoriesForAgent).toHaveBeenCalledExactlyOnceWith('main');
  expect(sync).toHaveBeenCalledExactlyOnceWith({ reason: 'agent-working-directory-updated' });
});


test('remote Agent changes notify every live window without an originating renderer', () => {
  const mainSend = vi.fn();
  const companionSend = vi.fn();
  const destroyedSend = vi.fn();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
    { isDestroyed: () => false, webContents: { id: 1, isDestroyed: () => false, send: mainSend } },
    { isDestroyed: () => false, webContents: { id: 2, isDestroyed: () => false, send: companionSend } },
    { isDestroyed: () => true, webContents: { id: 3, isDestroyed: () => false, send: destroyedSend } },
  ] as unknown as BrowserWindow[]);
  notifyAgentsChanged();
  expect(mainSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
  expect(companionSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
  expect(destroyedSend).not.toHaveBeenCalled();
});


test('a destroyed renderer is skipped without preventing other windows from refreshing', () => {
  const destroyedSend = vi.fn();
  const liveSend = vi.fn();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
    { isDestroyed: () => false, webContents: { id: 1, isDestroyed: () => true, send: destroyedSend } },
    { isDestroyed: () => false, webContents: { id: 2, isDestroyed: () => false, send: liveSend } },
  ] as unknown as BrowserWindow[]);
  notifyAgentsChanged();
  expect(destroyedSend).not.toHaveBeenCalled();
  expect(liveSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
});

test('a window closing during notification cannot prevent the remaining windows from refreshing', () => {
  const error = new Error('Object has been destroyed');
  const failedSend = vi.fn(() => { throw error; });
  const liveSend = vi.fn();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      { isDestroyed: () => false, webContents: { id: 1, isDestroyed: () => false, send: failedSend } },
      { isDestroyed: () => false, webContents: { id: 2, isDestroyed: () => false, send: liveSend } },
    ] as unknown as BrowserWindow[]);
    expect(() => notifyAgentsChanged()).not.toThrow();
    expect(liveSend).toHaveBeenCalledExactlyOnceWith(AgentIpcChannel.Changed);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[Agents] Failed to notify a window of agent changes:', error);
  } finally { warn.mockRestore(); }
});

function setupDeletion(deleteAgentWithRuntime: AgentHandlerDeps['deleteAgentWithRuntime']) {
  const deleteAgent = vi.fn(() => true);
  const syncOpenClawConfig = vi.fn().mockResolvedValue({ success: true, changed: true });
  const stopSession = vi.fn();
  const onSessionDeleted = vi.fn();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
  registerAgentHandlers({
    getAgentManager: () => ({
      getAgent: (id: string) => id === ExpertFixtureId.Data ? { id } : null,
      deleteAgent, captureOwner: () => null, assertCurrentOwner: vi.fn(),
    }),
    getCoworkStore: () => ({ listSessionIdsByAgent: () => ['expert-session'], agentOwnership: { assertDeletable: vi.fn() } }),
    getCoworkEngineRouter: () => ({ stopSession, onSessionDeleted, isSessionActive: () => false }),
    getIMGatewayManager: () => null,
    deleteAgentWithRuntime,
    syncOpenClawConfig,
  } as unknown as AgentHandlerDeps);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === AgentIpcChannel.Delete)![1];
  return {
    invoke: (id: string = ExpertFixtureId.Data) => handler({ sender: { id: 1 } } as Electron.IpcMainInvokeEvent, id),
    deleteAgent, syncOpenClawConfig, stopSession, onSessionDeleted,
  };
}

test('deletion commits local records and syncs only after the runtime deletion succeeds', async () => {
  let finishRuntime!: () => void;
  const ready = new Promise<void>(resolve => { finishRuntime = resolve; });
  const deleteAgentWithRuntime = vi.fn(async (_id: string, commit: () => boolean) => {
    await ready;
    return commit();
  });
  const { invoke, deleteAgent, syncOpenClawConfig, stopSession, onSessionDeleted } = setupDeletion(deleteAgentWithRuntime);
  const pending = invoke();
  await Promise.resolve();
  expect(stopSession).not.toHaveBeenCalled();
  expect(deleteAgent).not.toHaveBeenCalled();
  expect(syncOpenClawConfig).not.toHaveBeenCalled();
  expect(onSessionDeleted).not.toHaveBeenCalled();

  finishRuntime();
  expect(await pending).toEqual({ success: true, deleted: true, deletedSessionIds: ['expert-session'] });
  expect(deleteAgent).toHaveBeenCalledExactlyOnceWith(ExpertFixtureId.Data);
  expect(onSessionDeleted).toHaveBeenCalledExactlyOnceWith('expert-session');
  expect(syncOpenClawConfig).toHaveBeenCalledExactlyOnceWith({ reason: 'agent-deleted' });
});

test('gateway deletion failure keeps the local expert and task records for retry', async () => {
  const failure = new Error('Gateway unavailable');
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { invoke, deleteAgent, syncOpenClawConfig, onSessionDeleted } = setupDeletion(vi.fn().mockRejectedValue(failure));
  expect(await invoke()).toEqual({ success: false, error: failure.message });
  expect(deleteAgent).not.toHaveBeenCalled();
  expect(syncOpenClawConfig).not.toHaveBeenCalled();
  expect(onSessionDeleted).not.toHaveBeenCalled();
  expect(errorLog).toHaveBeenCalledExactlyOnceWith('[Agents] Failed to delete agent:', ExpertFixtureId.Data, failure);
});

test.each([AgentId.Main, 'missing-agent'])('deleting %s does not change the gateway roster', async id => {
  const deleteAgentWithRuntime = vi.fn();
  const { invoke, deleteAgent, syncOpenClawConfig, stopSession } = setupDeletion(deleteAgentWithRuntime);
  expect(await invoke(id)).toEqual({ success: true, deleted: false, deletedSessionIds: [] });
  expect(deleteAgentWithRuntime).not.toHaveBeenCalled();
  expect(deleteAgent).not.toHaveBeenCalled();
  expect(syncOpenClawConfig).not.toHaveBeenCalled();
  expect(stopSession).not.toHaveBeenCalled();
});

test('generateDraft delegates to deps.generateAgentDraft and returns structured errors when unavailable', async () => {
  const generateAgentDraft = vi.fn().mockResolvedValue({
    success: true,
    draft: {
      name: 'Notes Helper',
      description: 'Organize markdown notes',
      instructions: '- Keep notes concise',
      recommendedSkillIds: [],
      starterPrompts: ['Summarize today notes'],
    },
  });
  registerAgentHandlers({
    generateAgentDraft,
    resolveAgentWorkspacePath,
    syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: false }),
  } as unknown as AgentHandlerDeps);

  const handler = vi.mocked(ipcMain.handle).mock.calls
    .filter(([channel]) => channel === AgentIpcChannel.GenerateDraft)
    .at(-1)![1];

  const ok = await handler({} as Electron.IpcMainInvokeEvent, {
    mode: AgentDraftMode.Create,
    goal: 'Organize notes',
  });
  expect(generateAgentDraft).toHaveBeenCalledOnce();
  expect(ok).toMatchObject({ success: true, draft: { name: 'Notes Helper' } });

  registerAgentHandlers({
    resolveAgentWorkspacePath,
    syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: false }),
  } as unknown as AgentHandlerDeps);
  const unavailableHandler = vi.mocked(ipcMain.handle).mock.calls
    .filter(([channel]) => channel === AgentIpcChannel.GenerateDraft)
    .at(-1)![1];
  const unavailable = await unavailableHandler({} as Electron.IpcMainInvokeEvent, {
    mode: AgentDraftMode.Create,
    goal: 'Organize notes',
  });
  expect(unavailable).toMatchObject({
    success: false,
    errorCode: AgentDraftErrorCode.RequestFailed,
  });
});

test('generateDraft streams progress chunks to sender and supports cancellation via cancelDraft', async () => {
  let capturedSignal: AbortSignal | undefined;
  let releaseDraft!: () => void;
  const gate = new Promise<void>(resolve => { releaseDraft = resolve; });

  const generateAgentDraft = vi.fn(async (_req, options?: { signal?: AbortSignal; onProgress?: (p: { instructions?: string }) => void }) => {
    capturedSignal = options?.signal;
    options?.onProgress?.({ instructions: '- 流式第一段' });
    await gate;
    return options?.signal?.aborted
      ? { success: false as const, errorCode: AgentDraftErrorCode.Cancelled, error: 'Cancelled.' }
      : {
          success: true as const,
          draft: {
            name: 'Helper',
            description: '',
            instructions: '- 流式第一段\n- 流式第二段',
            recommendedSkillIds: [],
            starterPrompts: [],
          },
        };
  });

  registerAgentHandlers({
    generateAgentDraft,
    resolveAgentWorkspacePath,
    syncOpenClawConfig: vi.fn().mockResolvedValue({ success: true, changed: false }),
  } as unknown as AgentHandlerDeps);

  const generateHandler = vi.mocked(ipcMain.handle).mock.calls
    .filter(([channel]) => channel === AgentIpcChannel.GenerateDraft)
    .at(-1)![1];
  const cancelHandler = vi.mocked(ipcMain.handle).mock.calls
    .filter(([channel]) => channel === AgentIpcChannel.CancelDraft)
    .at(-1)![1];

  const sender = {
    id: 77,
    isDestroyed: () => false,
    send: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
  };

  const pending = generateHandler({ sender } as unknown as Electron.IpcMainInvokeEvent, {
    requestId: 'req-stream-1',
    mode: AgentDraftMode.Polish,
    goal: 'Polish',
  });

  expect(sender.send).toHaveBeenCalledWith(AgentIpcChannel.GenerateDraftChunk, {
    requestId: 'req-stream-1',
    instructions: '- 流式第一段',
  });
  expect(capturedSignal?.aborted).toBe(false);

  const cancelled = await cancelHandler({ sender } as unknown as Electron.IpcMainInvokeEvent, 'req-stream-1');
  expect(cancelled).toBe(true);
  expect(capturedSignal?.aborted).toBe(true);

  releaseDraft();
  const result = await pending;
  expect(result).toMatchObject({ success: false, errorCode: AgentDraftErrorCode.Cancelled });
});

test('updating an agent with rules and blank description asynchronously backfills description and notifies all windows', async () => {
  const sender = { id: 1, send: vi.fn() };
  const otherWindowSend = vi.fn();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
    { isDestroyed: () => false, webContents: sender },
    { isDestroyed: () => false, webContents: { id: 2, send: otherWindowSend } },
  ] as unknown as BrowserWindow[]);

  let storedAgent = {
    id: 'report-agent',
    name: '周报助手',
    description: '',
    systemPrompt: '',
    identity: '',
    workingDirectory: '',
    updatedAt: 100,
  };
  const updateAgent = vi.fn((_id: string, updates: Partial<typeof storedAgent>) => {
    storedAgent = { ...storedAgent, ...updates, updatedAt: storedAgent.updatedAt + 1 };
    return storedAgent;
  });
  const syncOpenClawConfig = vi.fn().mockResolvedValue({ success: true, changed: true });
  const generateAgentDraft = vi.fn().mockResolvedValue({
    success: true as const,
    draft: {
      name: '周报助手',
      description: '将零散资料整理为结论先行的周报',
      instructions: '帮我整理周报',
      recommendedSkillIds: [],
      starterPrompts: [],
    },
  });

  registerAgentHandlers({
    getAgentManager: () => ({
      getAgent: () => storedAgent,
      updateAgent,
    }),
    refreshImSessionWorkingDirectoriesForAgent: vi.fn(),
    syncOpenClawConfig,
    generateAgentDraft,
  } as unknown as AgentHandlerDeps);

  const updateHandler = vi.mocked(ipcMain.handle).mock.calls
    .filter(([channel]) => channel === AgentIpcChannel.Update)
    .at(-1)![1];

  const response = await updateHandler(
    { sender } as unknown as Electron.IpcMainInvokeEvent,
    'report-agent',
    { description: '', systemPrompt: '帮我整理周报' },
  );
  expect(response).toMatchObject({ success: true });

  await vi.waitFor(() => {
    expect(sender.send).toHaveBeenCalledWith(AgentIpcChannel.Changed);
  });

  expect(generateAgentDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: AgentDraftMode.Summary,
      existingInstructions: '帮我整理周报',
    }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(storedAgent.description).toBe('将零散资料整理为结论先行的周报');
  expect(syncOpenClawConfig).toHaveBeenCalledWith({ reason: 'agent-description-backfilled' });
  expect(otherWindowSend).toHaveBeenCalledTimes(2);
});
