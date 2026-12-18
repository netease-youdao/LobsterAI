import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';

import { ModelPresetId } from '../../shared/modelPresets/constants';
import { RemoteInputOperationPhase, RemoteInputReason, type RemoteResolvedInput } from '../../shared/remote/input';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { payloadHash } from './canonical';
import type { InputPreparationService, LocalPreparedInput } from './inputPreparationService';
import type { InboxEntry } from './remoteBridge';
import type { RemoteModelCatalog } from './remoteModelCatalog';
import { RemoteStore } from './remoteStore';
import { assertRemoteExecutionPermit, markRemoteExecutionDispatched, SessionCommandService } from './sessionCommandService';

const owner = { userId: 'A', scopeKey: 'personal' };
const resources: Array<() => void> = [];
afterEach(() => { for (const dispose of resources.splice(0)) dispose(); });
function fixture(create = false, initialTargetId: string | null = null, initialModel = 'provider/old', initialPreset: ModelPresetId | null = null, inheritedThinking = false) {
  let targetId = initialTargetId;
  const cwd = mkdtempSync(path.join(tmpdir(), 'input-command-'));
  const db = new Database(':memory:'); resources.push(() => { db.close(); rmSync(cwd, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,agent_id TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const remote = new RemoteStore(db);
  let modelOverride = initialModel; let thinkingLevel = 'low'; let modelPresetId = initialPreset;
  const insert = (model: string, thinking: string): { id: string } => {
    modelOverride = model; thinkingLevel = thinking;
    db.prepare("INSERT INTO cowork_sessions VALUES('local','Task',1,1,'idle','main',?,?)").run(model, thinking);
    remote.assignNew('local', owner, 'local_create'); remote.bindRemote('local', 'remote', 'pc'); return { id: 'local' };
  };
  if (!create) remote.transaction(() => insert(modelOverride, thinkingLevel));
  const store = { remote, runSessionTransaction: <T>(operation: () => T) => remote.transaction(operation), getConfig: () => ({ systemPrompt: '' }), assertAgentAccess: vi.fn(),
    getSession: () => ({ id: 'local', agentId: 'main', cwd, modelOverride, thinkingLevel, modelPresetId }),
    getAgent: () => ({ enabled: true, model: 'provider/new' }),
    agentOwnership: { get: () => ({ version: '1', ownerKind: 'default', deletedAt: null }), canView: () => true },
    createSession: (_title: string, _cwd: string, _prompt: string, _mode: string, _skills: string[], _agent: string, model: string, options: any) => insert(model, options.thinkingLevel),
    updateSession: (_id: string, patch: any) => {
      modelOverride = patch.modelOverride ?? modelOverride; thinkingLevel = patch.thinkingLevel ?? thinkingLevel;
      if (patch.modelPresetId !== undefined) modelPresetId = patch.modelPresetId;
      remote.transaction(() => db.prepare('UPDATE cowork_sessions SET model_override=?,thinking_level=? WHERE id=?').run(modelOverride, thinkingLevel, 'local'));
    } } as unknown as CoworkStore;
  const runtime = Object.assign(new EventEmitter(), { patchSession: vi.fn(async (): Promise<any> => ({ modelOverride: 'provider/new' })) });
  const onInputConfigurationChanged = vi.fn();
  const onRecovered = vi.fn();
  const service = new SessionCommandService(store, runtime as unknown as CoworkRuntime, () => owner, { onInputConfigurationChanged, onRecovered });
  const input: RemoteResolvedInput = { text: 'hello', agentId: 'main', expectedAgentVersion: '1', workspaceId: 'ws',
    model: { modelRef: 'new-model', version: '1' }, options: inheritedThinking ? {} : { thinkingLevel: 'high' }, attachments: [] };
  const manifest = { preparationId: 'prep', deviceId: 'pc', owner, targetId: targetId ?? undefined, resolvedInput: input, inputDigest: payloadHash(input), runtimeRef: 'provider/new', cwd, ...(inheritedThinking ? { inheritedThinking: 'high' } : {}) } as LocalPreparedInput;
  const preparations = { read: () => manifest, validate: vi.fn(), validatePaths: vi.fn(async () => {}), assertCurrentFiles: vi.fn(), bind: vi.fn(), executionOptions: async () => ({ prompt: 'hello', modelOverride: 'provider/new', thinkingLevel: 'high', imageAttachments: [] }) } as unknown as InputPreparationService;
  const resolveModel = vi.fn(() => {
    if (targetId !== initialTargetId) throw new Error('Old model reference is unavailable on the current target');
    return { item: { modelRef: 'new-model', version: '1', source: 'custom', displayName: 'Chat', providerLabel: 'Custom', thinking: { options: ['low', 'high'], default: 'low' } } };
  });
  const resolveRuntimeModel = vi.fn(() => resolveModel());
  const models = { resolve: resolveModel, resolveRuntime: resolveRuntimeModel } as unknown as RemoteModelCatalog;
  service.configureInput({ preparations, models, getDeviceId: () => 'pc', getTargetId: () => targetId });
  const send = vi.fn(async () => { assertRemoteExecutionPermit(); markRemoteExecutionDispatched(); return { success: true }; });
  service.configure(options => service.submit(options, true, send), options => service.submit(options, false, send));
  const request = { commandId: 'cmd', type: create ? 'create_session' : 'send_message', inputSchemaVersion: 2, sessionId: 'remote',
    expectedControlVersion: remote.controlVersion('local'), expectedInputVersion: create ? '0' : remote.inputVersion('local'),
    payload: { inputPreparationId: 'prep', inputDigest: manifest.inputDigest, resolvedInput: input } };
  const command = { commandId: 'cmd', type: request.type, request, requestHash: payloadHash(request), sessionId: 'remote', runId: 'run',
    status: 'claimed', statusVersion: '1', expiresAt: new Date(Date.now() + 60000).toISOString() };
  const binding = remote.transaction(() => service.prepare(command, owner, create ? cwd : null));
  const entry: InboxEntry = { targetId: targetId ?? undefined, command, owner, ...binding, state: 'executing', result: null };
  return { service, remote, runtime, send, entry, store, manifest, onInputConfigurationChanged, onRecovered, resolveModel, resolveRuntimeModel, switchTarget(next: string | null) { targetId = next; } };
}
it('retains the dispatched DSH model fence when the native acknowledgement is lost', async () => {
  const { service, entry, runtime, remote, send } = fixture();
  const patchRemoteSession = vi.fn(async (_id: string, _patch: unknown, beforeDispatch: () => void) => {
    beforeDispatch();
    throw new Error('native acknowledgement lost');
  });
  Object.assign(runtime, { patchRemoteSession });
  await expect(service.execute(entry, () => true)).rejects.toThrow('native acknowledgement lost');
  expect(runtime.patchSession).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(remote.get('inputFence:local')).toMatchObject({ operationId: 'cmd', phase: RemoteInputOperationPhase.Dispatched });
});

it('settles a lost model response only from the original native operation and never resends the prompt', async () => {
  const f = fixture();
  const proof = { nativeId: 'native', targetHash: 'a'.repeat(64) };
  let matched = false;
  const inspect = vi.fn(async (_id: string, operationId: string, target: unknown) => matched && operationId === 'cmd' && JSON.stringify(target) === JSON.stringify(proof));
  Object.assign(f.runtime, {
    patchRemoteSession: async (_id: string, _patch: unknown, beforeDispatch: (receipt: typeof proof) => void) => {
      beforeDispatch(proof); throw new Error('response lost');
    },
    queryModelOperation: inspect,
  });
  await expect(f.service.execute(f.entry, () => true)).rejects.toThrow('response lost');
  expect(await f.service.reconcileSession('local')).toBe(false);
  expect(f.store.getSession('local')?.modelOverride).toBe('provider/old');
  matched = true;
  expect(await f.service.reconcileSession('local')).toBe(true);
  expect(await f.service.reconcileSession('local')).toBe(true);
  expect(f.store.getSession('local')).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: 'high' });
  expect(f.remote.run('local')?.status).toBe('interrupted');
  expect(f.remote.get('inputFence:local')).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
});

it('starts a v2 task with the frozen session model and thinking override', async () => {
  const { service, entry, store, runtime, send } = fixture(true);
  expect(store.getSession('local', 0)).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: 'high' });
  await expect(service.execute(entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(runtime.patchSession).not.toHaveBeenCalled(); expect(send).toHaveBeenCalledTimes(1);
});
it('keeps model application and sending in one lane and accepts its own version increment', async () => {
  const { service, entry, runtime, remote, send } = fixture(); let finish!: () => void;
  runtime.patchSession.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const execution = service.execute(entry, () => true);
  await vi.waitFor(() => expect(runtime.patchSession).toHaveBeenCalledTimes(1));
  await expect(service.patchConfiguration('local', { model: 'provider/other' })).rejects.toThrow(RemoteInputReason.Busy);
  expect(send).not.toHaveBeenCalled(); finish();
  await expect(execution).resolves.toEqual({ outcome: 'started' });
  expect(remote.inputVersion('local')).toBe('1');
  expect(remote.get('inputOperation:cmd')).toMatchObject({ beforeVersion: '0', afterVersion: '1' });
  expect(send).toHaveBeenCalledTimes(1);
});
it('publishes a confirmed model change even when the send expires during patch', async () => {
  const { service, entry, runtime, remote, send, store } = fixture(); let finish!: () => void; let permitted = true;
  runtime.patchSession.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const execution = service.execute(entry, () => permitted);
  await vi.waitFor(() => expect(runtime.patchSession).toHaveBeenCalledTimes(1));
  permitted = false; finish();
  await expect(execution).rejects.toThrow(RemoteInputReason.Expired);
  expect(store.getSession('local', 0)?.modelOverride).toBe('provider/new');
  expect(remote.inputVersion('local')).toBe('1'); expect(remote.get('inputFence:local')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
it('retains a confirmed model patch without publishing old service references after a target switch', async () => {
  const f = fixture(false, 'target-a'); let finish!: () => void;
  f.runtime.patchSession.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const execution = f.service.execute(f.entry, () => true);
  await vi.waitFor(() => expect(f.runtime.patchSession).toHaveBeenCalledOnce());
  expect(f.remote.get('inputFence:local')).toMatchObject({ operationId: 'cmd', syncTargetId: 'target-a' });
  f.resolveModel.mockClear();
  f.switchTarget('target-b');
  const currentModel = { modelRef: 'target-b-model', version: '2' };
  f.remote.put('inputModel:local', currentModel);
  const rejected = expect(execution).rejects.toThrow(RemoteInputReason.Expired);
  finish(); await rejected;
  expect(f.store.getSession('local', 0)).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: 'high' });
  expect(f.remote.inputVersion('local')).toBe('1');
  expect(f.remote.get('inputFence:local')).toBeNull();
  expect(f.remote.get('inputOperation:target-a:cmd')).toMatchObject({ phase: 'model_applied', afterVersion: '1' });
  expect(f.remote.get('inputOperation:target-b:cmd')).toBeNull();
  // The real model change invalidates B's derived summary; A's IDs must not replace it.
  expect(f.remote.get('inputModel:local')).toBeNull();
  expect(f.remote.get('inputRun:run')).toBeNull();
  expect(f.resolveModel).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});
it('does not clear a replacement target fence after an old patch finishes', async () => {
  const f = fixture(false, 'target-a'); let finish!: () => void;
  f.runtime.patchSession.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const execution = f.service.execute(f.entry, () => true);
  await vi.waitFor(() => expect(f.runtime.patchSession).toHaveBeenCalledOnce());
  f.switchTarget('target-b');
  const replacement = { ...f.remote.get<Record<string, unknown>>('inputFence:local'), syncTargetId: 'target-b' };
  f.remote.put('inputFence:local', replacement);
  const rejected = expect(execution).rejects.toThrow(RemoteInputReason.Busy);
  finish(); await rejected;
  expect(f.remote.get('inputFence:local')).toEqual(replacement);
  expect(f.remote.get('inputOperation:target-b:cmd')).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
});
it('retains a durable fence for an unknown model patch instead of unlocking on timeout', async () => {
  const { service, entry, runtime, remote, send } = fixture();
  runtime.patchSession.mockImplementation(async () => {
    remote.put('inputFence:local', { ...remote.get<Record<string, unknown>>('inputFence:local'), phase: RemoteInputOperationPhase.Dispatched, gatewayProcessPid: 1234 });
    throw new Error('transport result unknown');
  });
  await expect(service.execute(entry, () => true)).rejects.toThrow('transport result unknown');
  expect(remote.get('inputFence:local')).toMatchObject({ operationId: 'cmd', phase: RemoteInputOperationPhase.Dispatched });
  remote.updateRun('local', 'failed');
  await expect(service.patchConfiguration('local', { model: 'provider/other' })).rejects.toMatchObject({ reason: RemoteInputReason.Busy });
  expect(send).not.toHaveBeenCalled();
});
it('rejects tampered prepared references before creating a run or patching the gateway', () => {
  const { service, entry, runtime } = fixture();
  const changed = structuredClone(entry.command); changed.request.payload.resolvedInput.text = 'changed';
  expect(() => service.prepare(changed, owner, null)).toThrow(RemoteInputReason.Stale);
  expect(runtime.patchSession).not.toHaveBeenCalled();
});


it('refreshes the desktop model catalog summary at a new input version', () => {
  const f = fixture();
  const first = f.service.recordCurrentInputModel('local');
  expect(first).toMatchObject({ modelRef: 'new-model', version: '1', thinkingLevel: 'low' });
  expect(f.remote.inputVersion('local')).toBe('1');
  expect(f.service.recordCurrentInputModel('local')).toEqual(first);
  expect(f.remote.inputVersion('local')).toBe('1');
  f.resolveRuntimeModel.mockReturnValueOnce({ item: { modelRef: 'new-model', version: '2', source: 'custom', displayName: 'Chat', providerLabel: 'Custom' } });
  expect(f.service.recordCurrentInputModel('local')).toEqual({ ...first, version: '2' });
  expect(f.remote.inputVersion('local')).toBe('2');
  expect(f.remote.get('inputModel:local')).toEqual({ ...first, version: '2' });
});

it('refreshes the desktop with the persisted mobile selection and clears the old preset', async () => {
  const f = fixture(false, null, 'provider/old', ModelPresetId.Balanced);
  f.onInputConfigurationChanged.mockImplementation(sessionId => ({
    session: f.store.getSession(sessionId, 0), sendCount: f.send.mock.calls.length,
  }));
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.runtime.patchSession).toHaveBeenCalledWith('local', { model: 'provider/new', thinkingLevel: 'high', contextWindow: null });
  expect(f.onInputConfigurationChanged).toHaveBeenCalledExactlyOnceWith('local');
  expect(f.onInputConfigurationChanged.mock.results[0].value).toMatchObject({
    session: { modelOverride: 'provider/new', modelPresetId: null, thinkingLevel: 'high' }, sendCount: 0,
  });
  expect(f.store.getSession('local', 0)).toMatchObject({ modelOverride: 'provider/new', modelPresetId: null });
});
it('preserves the bound preset and context window when mobile continues with the same model', async () => {
  const f = fixture(false, null, 'provider/new', ModelPresetId.Ultimate);
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.runtime.patchSession).toHaveBeenCalledWith('local', { model: 'provider/new', thinkingLevel: 'high' });
  expect(f.store.getSession('local', 0)?.modelPresetId).toBe(ModelPresetId.Ultimate);
  expect(f.onInputConfigurationChanged).toHaveBeenCalledExactlyOnceWith('local');
});
it('does not change the preset or refresh the desktop before model application is confirmed', async () => {
  const f = fixture(false, null, 'provider/old', ModelPresetId.Balanced);
  f.runtime.patchSession.mockRejectedValue(new Error('patch failed'));
  await expect(f.service.execute(f.entry, () => true)).rejects.toThrow('patch failed');
  expect(f.store.getSession('local', 0)).toMatchObject({ modelOverride: 'provider/old', modelPresetId: ModelPresetId.Balanced });
  expect(f.onInputConfigurationChanged).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});
it('refreshes a confirmed model change even if the send permit expires during patch', async () => {
  const f = fixture(false, null, 'provider/old', ModelPresetId.Balanced);
  let permitted = true;
  f.runtime.patchSession.mockImplementation(async () => { permitted = false; });
  await expect(f.service.execute(f.entry, () => permitted)).rejects.toThrow(RemoteInputReason.Expired);
  expect(f.store.getSession('local', 0)).toMatchObject({ modelOverride: 'provider/new', modelPresetId: null });
  expect(f.onInputConfigurationChanged).toHaveBeenCalledExactlyOnceWith('local');
  expect(f.send).not.toHaveBeenCalled();
});
it('does not turn a desktop notification failure into a failed remote send', async () => {
  const f = fixture();
  f.onInputConfigurationChanged.mockImplementation(() => { throw new Error('window closed'); });
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.send).toHaveBeenCalledOnce();
});
it.each([true, false])('reconciles the preset with the confirmed gateway model after an unknown patch (changed=%s)', async changed => {
  const f = fixture(false, null, 'provider/old', ModelPresetId.Balanced);
  f.remote.put('inputFence:local', { operationId: 'unknown', phase: RemoteInputOperationPhase.Unknown, gatewayProcessPid: 123 });
  Object.assign(f.runtime, { querySessionRecovery: vi.fn(async () => ({ hasActiveRun: false, previousWriterStopped: true,
    configuration: { modelOverride: changed ? 'provider/new' : 'provider/old', thinkingLevel: 'high' } })) });
  await f.service.reconcileSession('local');
  expect(f.store.getSession('local', 0)?.modelPresetId).toBe(changed ? null : ModelPresetId.Balanced);
  expect(f.onRecovered).toHaveBeenCalledExactlyOnceWith('local');
  expect(f.remote.get('inputFence:local')).toBeNull();
});

it('publishes the confirmed explicit model while the caller clears the previous preset', async () => {
  const f = fixture(false, null, 'provider/old', ModelPresetId.Balanced);
  f.remote.updateRun('local', 'succeeded');
  await f.service.patchConfiguration('local', { model: 'provider/new', thinkingLevel: 'high' });
  // The desktop IPC caller clears the old preset after patchConfiguration returns.
  f.store.updateSession('local', { modelPresetId: null });
  f.service.recordCurrentInputModel('local');
  expect(f.resolveRuntimeModel).toHaveBeenLastCalledWith(owner, 'pc', 'provider/new');
  expect(f.remote.get('inputModel:local')).toMatchObject({ modelRef: 'new-model', thinkingLevel: 'high' });
});

it.each([
  ['lobsterai-server/yd-fast', ModelPresetId.Balanced],
  ['lobsterai-server/yd-ultra', ModelPresetId.Ultimate],
])('freezes the mobile preset before dispatch: %s', async (runtimeRef, presetId) => {
  for (const create of [true, false]) {
    const f = fixture(create);
    f.manifest.runtimeRef = runtimeRef;
    f.resolveModel.mockReturnValue({ item: { modelRef: 'new-model', version: '1', source: 'subscription',
      displayName: 'Preset', providerLabel: 'LobsterAI', thinking: { options: ['low', 'high'], default: 'low' } } });
    await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
    expect(f.remote.get('inputRun:run')).toMatchObject({ modelPresetId: presetId });
    f.store.updateSession('local', { modelPresetId: null, modelOverride: 'provider/later' });
    expect(f.remote.get('inputRun:run')).toMatchObject({ modelPresetId: presetId });
  }
});

it('freezes keep-session preset bindings even when their route is already concrete', async () => {
  const f = fixture();
  f.manifest.presetBinding = { mode: 'keep_session', presetId: ModelPresetId.Ultimate,
    physicalModel: { modelRef: 'physical', version: '1' }, sessionThinkingLevel: 'high', thinkingLevel: 'high' };
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.remote.get('inputRun:run')).toMatchObject({ modelPresetId: ModelPresetId.Ultimate });
});

it('does not treat custom virtual-looking model names as subscription presets', async () => {
  const f = fixture(); f.manifest.runtimeRef = 'custom/yd-fast';
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.remote.get('inputRun:run')).toMatchObject({ modelPresetId: null });
});

it('keeps inherited custom thinking in a new session and execution while hiding unavailable remote choices', async () => {
  const f = fixture(true, null, 'provider/old', null, true);
  expect(f.store.getSession('local', 0)).toMatchObject({ thinkingLevel: 'high' });
  f.resolveModel.mockReturnValue({ item: { modelRef: 'new-model', version: '1', source: 'custom', displayName: 'Chat', providerLabel: 'Custom', thinking: { options: [], default: null } } } as any);
  expect(f.service.recordCurrentInputModel('local')).toMatchObject({ thinkingLevel: null });
  await expect(f.service.execute(f.entry, () => true)).resolves.toEqual({ outcome: 'started' });
  expect(f.store.getSession('local', 0)).toMatchObject({ thinkingLevel: 'high' });
  expect(f.send).toHaveBeenCalledOnce();
});
