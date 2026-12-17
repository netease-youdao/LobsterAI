import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

test('Cordis child contexts share host state only within the same root', async () => {
  const { getHostState } = await import('../dsh-bundles/lobsterai-host/plugins/shared-state.mjs');
  const rootKey = Symbol.for('cordis.root');
  const root = {};
  const first = getHostState({ [rootKey]: root });
  expect(getHostState({ [rootKey]: root })).toBe(first);
  expect(getHostState({ [rootKey]: {} })).not.toBe(first);
});

test('a desktop workspace decision cannot approve a tool bound to another execution host', async () => {
  const { apply } = await import('../dsh-bundles/lobsterai-host/plugins/approval-guard.mjs');
  const on = vi.fn();
  apply({ on, tools: { guard: vi.fn() }, effect: vi.fn() });
  const [, preflight] = on.mock.calls.find(([name, , options]) => name === 'tools/pre-execute' && options?.prepend)!;
  const next = vi.fn();
  expect(await preflight({ host: { id: 'non-local' }, name: 'bash' }, next)).toMatchObject({ kind: 'deny' });
  expect(next).not.toHaveBeenCalled();
  await preflight({ name: 'bash' }, next);
  expect(next).toHaveBeenCalledOnce();
});

test('only native subagents inherit the bound Cowork permission, persona, and trace context', async () => {
  const plugin = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/shared-state.mjs')).href;
  const { resolveSessionContext } = await import(plugin);
  const headers = new Map([
    ['child', { origin: 'subagent', parentSession: 'parent' }],
    ['nested', { origin: 'subagent', parentSession: 'child' }],
    ['fork', { parentSession: 'parent' }],
    ['loop', { origin: 'subagent', parentSession: 'loop' }],
  ]);
  const ctx = { get: () => ({ get: (id: string) => ({ session: { header: headers.get(id) } }) }) };
  const bound = { coworkSessionId: 'desktop', agentId: 'expert', permissionPreset: 'read-only' };
  const state = { sessionContexts: new Map([['parent', bound]]) };
  expect(resolveSessionContext(ctx, state, 'nested')).toBe(bound);
  expect(resolveSessionContext(ctx, state, 'fork')).toBeUndefined();
  expect(resolveSessionContext(ctx, state, 'loop')).toBeUndefined();
});
