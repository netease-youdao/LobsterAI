import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { WorkbenchCommandScope } from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkStore } from '../../coworkStore';
import type { DshBootstrap } from './dshBootstrap';
import { commandCatalog, PreviewCommands } from './previewCommands';

const target = { scope: WorkbenchCommandScope.Session, sessionId: 'local', viewId: 'view' } as const;
const home = { scope: WorkbenchCommandScope.Home, cwd: path.resolve('fixture') } as const;
const descriptor = { name: 'game-studio', description: 'Game Studio', input: { hint: 'status' } };
const line = '/game-studio status {"project":"two words"}';

function fixture() {
  const state = { current: true, mounted: true, busy: false, blank: true, cwd: home.cwd, bound: false };
  const client = {
    listCommands: vi.fn(async () => [descriptor]),
    listSessionSkills: vi.fn(async (): Promise<{ skills: unknown[] }> => ({ skills: [] })),
    executeCommand: vi.fn(async () => ({ result: { kind: 'success', text: 'ok' } })),
    createSession: vi.fn(async () => ({ sessionId: 'blank' })),
    getSessionProjections: vi.fn(async () => ({ values: {
      workingDirectory: state.cwd, sessionListMetadata: { blank: state.blank },
    } })),
    promptSession: vi.fn(),
  };
  const setPermissionPreset = vi.fn();
  const createSession = vi.fn();
  const access = {
    current: () => state.current,
    store: {
      getVisibleAgent: () => ({ enabled: true }), remoteCreationOwner: () => null,
      getSessionIdByClaudeSessionId: () => null, createSession,
    } as unknown as CoworkStore,
    bootstrap: {
      runtimeAdapter: {
        isInternalDshSession: () => false, isLocallyActiveTurn: () => state.busy,
        getEffectivePermissionPreset: () => 'read-only',
      },
      localDshBindingStore: {
        getByDshSessionId: (id: string) => id === 'native' || state.bound ? { coworkSessionId: 'local' } : undefined,
        isExcludedSession: () => false, isHistoryStillReferenced: () => false,
      },
      previewWorkbench: { commandSession: (id: string) => id === target.viewId && state.mounted ? 'native' : null },
      hostManager: { getClient: () => client, setPermissionPreset },
    } as unknown as DshBootstrap,
  };
  return { access, client, state, commands: new PreviewCommands(), createSession, setPermissionPreset };
}

describe('DSH command execution from the Cowork composer', () => {
  test('keeps command precedence and exposes only explicit skills as prompt references', async () => {
    const { access, commands, client } = fixture();
    client.listSessionSkills.mockResolvedValueOnce({ skills: [descriptor, { name: 'alternate' }, { name: 'plan' }] });
    expect(await commands.list(target, access)).toEqual([
      expect.objectContaining({ name: descriptor.name }), { name: 'alternate', description: '', skill: true },
    ]);
    expect((await commands.run(target, '/alternate', access)).ok).toBe(false);
    expect(client.executeCommand).not.toHaveBeenCalled();
    client.listSessionSkills.mockRejectedValueOnce(new Error('unsupported'));
    expect(await commands.list(target, access)).toHaveLength(1);
  });
  test('checks attachment opt-in, retains failed stages, and rechecks the active selection after upload', async () => {
    const { access, client, commands, state } = fixture();
    const stageId = 'e2f49781-9391-46cf-b09f-5c748f211674';
    const files = { stageIds: [stageId], images: [] };
    const receipt = { type: 'file' as const, receiptId: 'accepted' };
    const loaded = { attachments: [receipt], consumedStageIds: [stageId] };
    const resolveForDshCommand = vi.fn(async () => loaded);
    const discardMany = vi.fn(async () => {});
    const request = { ...access, commandStages: () => ({ resolveForDshCommand, discardMany }) };
    expect((await commands.run(target, line, request, files)).ok).toBe(false);
    expect(resolveForDshCommand).not.toHaveBeenCalled();
    const supported = { ...descriptor, input: { ...descriptor.input, attachments: true } };
    client.listCommands.mockResolvedValue([supported]);
    expect((await commands.run(target, line, request, { ...files, stageIds: ['../other'] })).ok).toBe(false);
    client.executeCommand.mockResolvedValueOnce({ result: { kind: 'error', text: 'retry' } });
    expect((await commands.run(target, line, request, files)).ok).toBe(false);
    expect(discardMany).not.toHaveBeenCalled();
    expect((await commands.run(target, line, request, files)).ok).toBe(true);
    expect(client.executeCommand).toHaveBeenCalledWith({ agentId: 'native', line, submittedAttachments: [receipt] }, expect.any(AbortSignal));
    expect(discardMany).toHaveBeenCalledWith([stageId]);
    client.listCommands.mockResolvedValueOnce([supported]).mockResolvedValueOnce([]);
    expect((await commands.run(target, line, request, files)).ok).toBe(false);
    resolveForDshCommand.mockImplementationOnce(async () => { state.mounted = false; return loaded; });
    expect((await commands.run(target, line, request, files)).ok).toBe(false);
    expect(client.executeCommand).toHaveBeenCalledTimes(2);
    expect(discardMany).toHaveBeenCalledTimes(1);
  });

  test('exposes plain host descriptors, with no spoofing of the product commands', () => {
    expect(commandCatalog([descriptor, descriptor, { name: 'plan' }, { name: 'btw' }, { name: 'bad\nname' },
      { name: '/other' }, { name: 'x', description: 'hello\u202eworld', code: 'ignored' }])).toEqual([
      { name: 'game-studio', description: 'Game Studio', hint: 'status' }, { name: 'x', description: 'hello world' },
    ]);
  });

  test('uses the mounted agent only, preserves arguments, and returns native failures without a model fallback', async () => {
    const { access, commands, client } = fixture();
    expect(await commands.list(target, access)).toEqual([expect.objectContaining({ name: 'game-studio' })]);
    expect(await commands.run(target, line, access)).toEqual({ ok: true, text: 'ok' });
    expect(client.executeCommand).toHaveBeenCalledWith({ agentId: 'native', line }, expect.any(AbortSignal));
    client.executeCommand.mockResolvedValueOnce({ result: { kind: 'error', text: 'bad arguments' } });
    expect(await commands.run(target, line, access)).toEqual({ ok: false, text: 'bad arguments' });
    expect(client.promptSession).not.toHaveBeenCalled();
  });

  test('blocks cross-task access, removed commands, concurrent runs and stale account responses', async () => {
    const { access, commands, client, state } = fixture();
    expect(await commands.list({ ...target, sessionId: 'other' }, access)).toBeNull();
    expect((await commands.run({ ...target, viewId: 'other' }, line, access)).ok).toBe(false);
    for (const value of ['/plan', '/goal test', '/btw question', '/removed', 'plain']) {
      expect((await commands.run(target, value, access)).ok).toBe(false);
    }
    state.busy = true;
    expect((await commands.run(target, line, access)).ok).toBe(false);
    state.busy = false;
    client.listCommands.mockImplementationOnce(async () => { state.mounted = false; return [descriptor]; });
    expect((await commands.run(target, line, access)).ok).toBe(false);
    expect(client.executeCommand).not.toHaveBeenCalled();
    state.mounted = true;
    const results = await Promise.all([commands.run(target, line, access), commands.run(target, line, access)]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(client.executeCommand).toHaveBeenCalledOnce();
    client.executeCommand.mockImplementationOnce(async () => {
      state.current = false;
      return { result: { kind: 'success', text: 'private' } };
    });
    expect(await commands.run(target, line, access)).not.toMatchObject({ text: 'private' });
  });

  test('checks home directory, permission and draft ownership without inserting a local task', async () => {
    const { access, commands, client, state, createSession, setPermissionPreset } = fixture();
    await Promise.all([commands.list(home, access), commands.list(home, access)]);
    expect(client.createSession).toHaveBeenCalledOnce();
    expect((await commands.run(home, line, access)).ok).toBe(true);
    expect(setPermissionPreset).toHaveBeenCalledWith('read-only', 'blank', expect.any(Function));
    expect(client.executeCommand).toHaveBeenCalledWith({ agentId: 'blank', line }, expect.any(AbortSignal));
    state.blank = false;
    expect((await commands.run(home, line, access)).ok).toBe(false);
    state.blank = true;
    state.cwd = path.resolve('other');
    expect((await commands.run(home, line, access)).ok).toBe(false);
    state.cwd = home.cwd;
    state.bound = true;
    expect((await commands.run(home, line, access)).ok).toBe(false);
    expect(client.executeCommand).toHaveBeenCalledOnce();
    expect(createSession).not.toHaveBeenCalled();
  });
});
