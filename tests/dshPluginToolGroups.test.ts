import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

import { DshPermissionPreset } from '../src/shared/dshEngine/hostConstants';
import { RECOVERABLE_PLUGINS } from '../src/shared/dshEngine/pluginRecovery';
import { PluginToolId, PluginToolMode } from '../src/shared/dshEngine/workbench';

interface Group { name: string; tools: string[]; id: string; digest: string }
type Registry = Map<string, { lobsterOwner: string }>;
const url = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/plugin-tool-groups.mjs')).href;
const lib = await import(url) as {
  reviewedGroups: Group[];
  preferenceType: string;
  PluginMode: typeof PluginToolMode;
  pluginGroupResolver(verify: (group: Group) => boolean):
    (registry: Registry, scope: { registrations: Registry; restrictableNames: Set<string> }) => Group[];
  readGroupChoices(agent: unknown, groups: Group[]): Map<string, { mode: string; open: boolean }>;
  localPluginToolsBlocked(bound: unknown, preset?: string): boolean;
  requiresPluginApproval(name: string): boolean;
  pluginApprovalProof(exec: unknown, bound: unknown, preset?: string): string | undefined;
};
const [first] = lib.reviewedGroups;

describe('plugin tool visibility and approval', () => {
  test('agrees with the desktop pilot and requires a complete, verified, unshadowed registration', () => {
    expect(lib.PluginMode).toEqual(PluginToolMode);
    expect(lib.reviewedGroups.map(group => group.id).sort()).toEqual(Object.values(PluginToolId).sort());
    expect(lib.reviewedGroups.map(group => group.name).sort()).toEqual([...RECOVERABLE_PLUGINS].sort());
    const registry = new Map(first.tools.map(tool => [tool, { lobsterOwner: first.name }]));
    const scope = { registrations: new Map(), restrictableNames: new Set(first.tools) };
    const verify = vi.fn(() => true);
    const resolve = lib.pluginGroupResolver(verify);
    expect(resolve(registry, scope)).toEqual([first]);
    expect(resolve(registry, scope)).toEqual([first]);
    expect(verify).toHaveBeenCalledOnce();
    const tool = first.tools[1];
    scope.registrations.set(tool, { lobsterOwner: first.name });
    expect(resolve(registry, scope)).toEqual([]);
    scope.registrations.clear();
    registry.set(tool, { lobsterOwner: 'different' });
    expect(resolve(registry, scope)).toEqual([]);
    registry.set(tool, { lobsterOwner: first.name });
    verify.mockReturnValue(false);
    expect(resolve(registry, scope)).toEqual([]);
    expect(verify).toHaveBeenCalledTimes(2);
    registry.delete(tool);
    expect(resolve(registry, scope)).toEqual([]);
  });

  test('resumes old tool headers, ignores inherited events and scopes preferences to the verified digest', () => {
    const snapshotEvents = vi.fn().mockReturnValue([]);
    const session = { inheritedEventCount: 8, snapshotEvents,
      requestHeader: () => ({ tools: [{ name: first.tools[0] }] }) };
    const read = () => lib.readGroupChoices({ session }, lib.reviewedGroups).get(first.id);
    expect(read()).toEqual({ mode: PluginToolMode.Auto, open: true });
    expect(snapshotEvents).toHaveBeenCalledWith(8);
    const event = { type: lib.preferenceType, ignorable: true,
      data: { id: first.id, digest: first.digest, mode: PluginToolMode.Hidden, open: true } };
    snapshotEvents.mockReturnValue([event, { ...event, data: { ...event.data, digest: 'old', mode: PluginToolMode.Always } }]);
    expect(read()).toEqual({ mode: PluginToolMode.Hidden, open: false });
    snapshotEvents.mockReturnValue([{ ...event, data: { ...event.data, mode: PluginToolMode.Auto, open: false } }]);
    expect(read()).toEqual({ mode: PluginToolMode.Auto, open: false });
  });

  test('invalidates one-shot permissions on changes to owner, arguments, authority, or the call itself', () => {
    const bound = { coworkSessionId: 'local', traceId: 'turn' };
    const exec = { name: 'game_studio_share', callId: 'call', agent: { id: 'agent' }, arguments: { version: 1 } };
    const proof = lib.pluginApprovalProof(exec, bound, DshPermissionPreset.WorkspaceWrite);
    expect(proof).toBeTruthy();
    expect(lib.requiresPluginApproval(exec.name)).toBe(true);
    expect(lib.requiresPluginApproval(first.tools[0])).toBe(false);
    for (const override of [{ remoteAllowedAgentIds: [] }, { permissionPreset: DshPermissionPreset.ReadOnly }, { sideChat: true }]) {
      expect(lib.localPluginToolsBlocked(override)).toBe(true);
      expect(lib.pluginApprovalProof(exec, { ...bound, ...override })).toBeUndefined();
    }
    expect(lib.pluginApprovalProof(exec, { ...bound, externalTurnActive: true })).toBeUndefined();
    expect(lib.pluginApprovalProof(exec, { ...bound, coworkSessionId: 'other' }, DshPermissionPreset.WorkspaceWrite)).not.toBe(proof);
    for (const override of [{ arguments: { version: 2 } }, { callId: 'other' }, { name: 'game_studio_publish' }]) {
      expect(lib.pluginApprovalProof({ ...exec, ...override }, bound, DshPermissionPreset.WorkspaceWrite)).not.toBe(proof);
    }
  });
});
