import { expect, test } from 'vitest';

// @ts-expect-error Bundled Cordis plugin has no TypeScript declaration.
import { installLegacyAgentRoots } from '../dsh-bundles/lobsterai-host/plugins/legacy-agent-roots.mjs';

test('legacy card plugins see only attached live roots and historical forks', () => {
  const agent = (id: string, origin: string) => ({ id, session: { id, header: { origin } } });
  const main = agent('a', 'user');
  const fork = agent('b', 'fork');
  const live = [main, fork, agent('c', 'subagent')];
  const registry = {
    list: () => [...live, { ...main }, { ...main, id: 'unknown' }],
    get: (id: string) => live.find(value => value.id === id),
  } as { list: () => unknown[]; get: (id: string) => unknown; roots?: () => unknown[] };
  const dispose = installLegacyAgentRoots(registry);
  expect(registry.roots?.()).toEqual([main, fork]);
  live.shift();
  expect(registry.roots?.()).toEqual([fork]);
  expect(installLegacyAgentRoots(registry)).toBeUndefined();
  dispose();
  expect(registry.roots).toBeUndefined();
  const own = () => [fork];
  registry.roots = own;
  expect(installLegacyAgentRoots(registry)).toBeUndefined();
  expect(registry.roots).toBe(own);
});
