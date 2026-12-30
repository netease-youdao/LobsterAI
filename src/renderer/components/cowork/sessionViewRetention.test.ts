import { describe, expect, test } from 'vitest';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { BuiltinSessionViewId, DshContextViewId } from '../../../shared/dshEngine/sessionExtensions';
import { currentSessionView, selectSessionView, type TrajectoryOwner } from './sessionViewRetention';

const { Chat, Trajectory } = BuiltinSessionViewId;
const sessionId = 'local-a';
const owner: TrajectoryOwner = {
  sessionId, dshSessionId: 'dsh-a', accountGeneration: 1, permissionPreset: DshPermissionPreset.ReadOnly,
};

describe('trajectory retention', () => {
  test('only an opened trajectory can survive a return to chat', () => {
    const chat = selectSessionView(undefined, sessionId, Chat, owner);
    expect(chat.trajectory).toBeUndefined();
    const open = selectSessionView(chat, sessionId, Trajectory, owner);
    const hidden = selectSessionView(open, sessionId, Chat, owner);
    expect(hidden.id).toBe(Chat);
    expect(hidden.trajectory).toBe(owner);
    expect(selectSessionView(hidden, sessionId, Chat, owner)).toBe(hidden);
    const reopened = selectSessionView(hidden, sessionId, Trajectory, owner);
    expect(reopened.id).toBe(Trajectory);
    expect(reopened.trajectory).toBe(owner);
    expect(reopened).not.toBe(hidden);
  });

  test('a plugin switch releases the trajectory and plugin guests still detach on return', () => {
    const open = selectSessionView(undefined, sessionId, Trajectory, owner);
    const plugin = selectSessionView(open, sessionId, DshContextViewId.Context, owner);
    expect(plugin.trajectory).toBeUndefined();
    expect(selectSessionView(plugin, sessionId, Chat, owner).trajectory).toBeUndefined();
    expect(selectSessionView(open, sessionId, Chat, undefined).trajectory).toBeUndefined();
  });

  test('an active or hidden trajectory cannot outlive its binding, permissions or account', () => {
    const open = selectSessionView(undefined, sessionId, Trajectory, owner);
    const hidden = selectSessionView(open, sessionId, Chat, owner);
    for (const selection of [open, hidden]) {
      expect(currentSessionView(selection, sessionId, owner)).toBe(selection);
      expect(currentSessionView(selection, 'local-b', owner)).toBeUndefined();
      for (const next of [
        undefined,
        { ...owner, dshSessionId: 'dsh-b' },
        { ...owner, accountGeneration: 2 },
        { ...owner, permissionPreset: DshPermissionPreset.WorkspaceWrite },
        { ...owner }, // Back to A after a binding change.
      ]) {
        expect(currentSessionView(selection, sessionId, next)).toBeUndefined();
      }
    }
  });
});
