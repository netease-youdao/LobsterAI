import { expect, test, vi } from 'vitest';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { DshSessionPermissionUpdate } from './dshSessionPermissionUpdate';

test('the last confirmed preset survives deferred or unrelated Host acknowledgments', async () => {
  const pending = new DshSessionPermissionUpdate(() => undefined);
  const commit = vi.fn();
  const preset = DshPermissionPreset.ReadOnly;
  for (const response of [{ deferred: true }, { preset, appliedSessions: ['other'] }, { preset, configuredForNextActivation: 'other' }]) {
    await expect(pending.apply('cw', 'native', preset, async () => response, () => {}, commit)).rejects.toThrow();
    expect(pending.get('cw')?.preset).toBe(preset);
    expect(commit).not.toHaveBeenCalled();
  }
  await pending.apply('cw', 'native', preset, async () => ({ preset, configuredForNextActivation: 'native' }), () => {}, commit);
  expect(commit).toHaveBeenCalledOnce();
  expect(pending.get('cw')).toBeNull();
});

test('a late expansion cannot commit over a newly requested restriction', async () => {
  const pending = new DshSessionPermissionUpdate(() => undefined);
  const response = Promise.withResolvers<Record<string, unknown>>();
  const first = vi.fn(), last = vi.fn();
  const previous = pending.apply('cw', 'native', DshPermissionPreset.FullAccess, () => response.promise, () => {}, first);
  const next = pending.apply('cw', 'native', DshPermissionPreset.ReadOnly,
    async () => ({ preset: DshPermissionPreset.ReadOnly, appliedSessions: ['native'] }), () => {}, last);
  response.resolve({ preset: DshPermissionPreset.FullAccess, appliedSessions: ['native'] });
  await expect(previous).rejects.toThrow();
  await next;
  expect(first).not.toHaveBeenCalled();
  expect(last).toHaveBeenCalledOnce();
});

test('an unconfirmed remote expansion cannot be replayed by the next turn', async () => {
  const updates = new DshSessionPermissionUpdate(() => undefined);
  const commit = vi.fn();
  const preset = DshPermissionPreset.FullAccess;
  await expect(updates.applyRemote('cw', 'native', preset, async () => ({ deferred: true }), () => {}, commit)).rejects.toThrow();
  expect(updates.get('cw')).toBeNull();
  expect(commit).not.toHaveBeenCalled();
  await updates.applyRemote('cw', 'native', preset, async () => ({ preset, appliedSessions: ['native'] }), () => {}, commit);
  expect(commit).toHaveBeenCalledOnce();
});

test('a local restriction supersedes an in-flight remote expansion and blocks a second remote write', async () => {
  const updates = new DshSessionPermissionUpdate(() => undefined);
  const receipt = Promise.withResolvers<Record<string, unknown>>();
  const expand = DshPermissionPreset.FullAccess;
  const restrict = DshPermissionPreset.ReadOnly;
  const send = vi.fn(() => receipt.promise);
  const remoteCommit = vi.fn();
  const localCommit = vi.fn();
  const remote = updates.applyRemote('cw', 'native', expand, send, () => {}, remoteCommit);
  const local = updates.apply('cw', 'native', restrict,
    async () => ({ preset: restrict, appliedSessions: ['native'] }), () => {}, localCommit);
  await expect(updates.applyRemote('cw', 'native', expand, send, () => {}, remoteCommit)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  receipt.resolve({ preset: expand, appliedSessions: ['native'] });
  await expect(remote).rejects.toThrow();
  await local;
  expect(remoteCommit).not.toHaveBeenCalled();
  expect(localCommit).toHaveBeenCalledOnce();
  expect(updates.get('cw')).toBeNull();
});
