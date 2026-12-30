import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { apply } = require('../dsh-bundles/lobsterai-host/plugins/embed-shell/host.mjs');
const Core = {
  Bootstrap: '@deepseek-ai/dsh-client-modules',
  Trajectory: '@deepseek-ai/dsh-client-ui-trajectory',
  Attachment: '@deepseek-ai/dsh-client-ui-attachment',
  Mask: '@deepseek-ai/dsh-client-ui-secret-mask',
  Theme: '@deepseek-ai/dsh-client-ui-theme',
  Hmr: '@deepseek-ai/dsh-client-hmr',
  Renderer: '@deepseek-ai/dsh-client-ui-renderer',
  React: '@deepseek-ai/dsh-client-ui-react',
  Embed: '@lobsterai/dsh-embed-shell',
  Extra: 'dsh-extra',
} as const;

const entries = Object.values(Core).map(id => ({
  id, rev: id, url: 'plugins/??' + id,
  inject: id === Core.Trajectory ? [Core.Renderer] : [],
  external: id === Core.Renderer ? ['react', Core.React + '/client'] : [],
  immediately: id === Core.Hmr || id === Core.Extra,
}));
const batches = [
  { phase: 'bootstrap', entries: [Core.Bootstrap], rev: 'boot', url: 'boot.js' },
  { phase: 'application', entries: entries.slice(1).map(row => row.id), rev: 'all', url: 'all.js' },
];

const Injection = { Preload: 'script-preload', Inline: 'script', Global: 'global' } as const;

function boot(trajectory: boolean, graph = { entries, batches }) {
  const scripts = [
    { kind: Injection.Preload, src: 'all.js' },
    { kind: Injection.Preload, src: 'unrelated.js' },
    { kind: Injection.Global, name: '__DSH_BOOT__', value: graph },
  ] as Array<{ kind: string; src?: string; name?: string; text?: string; value?: typeof graph }>;
  const modules = {
    on(event: string, add: (items: typeof scripts) => void) {
      expect(event).toBe('webserver/index-inject');
      add(scripts);
    },
  };
  apply({ inject: (_keys: string[], mount: (ctx: typeof modules) => void) => mount(modules) });
  const preloaded: string[] = [];
  const document = { createElement: () => ({}), head: { append: (link: HTMLLinkElement) => preloaded.push(link.href) } };
  const context = { document, window: trajectory ? { lobsterTrajectorySessionId: 'selected' } : {}, __DSH_BOOT__: graph };
  for (const script of scripts) {
    if (script.kind === Injection.Inline && script.text) runInNewContext(script.text, context);
  }
  expect(preloaded).toEqual(trajectory ? [] : ['all.js']);
  expect(scripts[1]).toEqual({ kind: Injection.Preload, src: 'unrelated.js' });
  return context.__DSH_BOOT__;
}

test('trajectory loads the official UI, display protections and transitive dependencies only', () => {
  const graph = boot(true);
  const ids = graph.entries.map(row => row.id);
  expect(ids).toEqual([Core.Bootstrap, Core.Trajectory, Core.Attachment, Core.Mask, Core.Theme, Core.Renderer, Core.React, Core.Embed]);
  expect(graph.batches[0]).toEqual(batches[0]);
  expect(graph.batches.flatMap(batch => batch.entries)).toEqual(ids);
  for (const batch of graph.batches.slice(1)) {
    expect(batch.url).toBe(entries.find(row => row.id === batch.entries[0])?.url);
  }
  expect(entries).toHaveLength(10);
  expect(batches).toHaveLength(2);
});

test('ordinary pages and an unrecognized boot graph retain the original injection', () => {
  const graph = { entries, batches };
  expect(boot(false, graph)).toBe(graph);
  const incomplete = { entries: entries.filter(row => row.id !== Core.Mask), batches };
  expect(boot(true, incomplete)).toBe(incomplete);
});
