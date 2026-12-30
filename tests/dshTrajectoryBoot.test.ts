import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

import { DSH_CONTEXT_PLUGIN } from '../src/shared/dshEngine/sessionExtensions';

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
  Context: DSH_CONTEXT_PLUGIN,
  RightSidebar: '@deepseek-ai/dsh-client-ui-sidebar-right',
  Subagent: '@deepseek-ai/dsh-client-ui-subagent',
} as const;

const entries = Object.values(Core).map(id => ({
  id, rev: id, url: 'plugins/??' + id,
  inject: id === Core.Trajectory ? [Core.Renderer] : id === Core.Context ? [Core.RightSidebar] : [],
  external: id === Core.Renderer ? ['react', Core.React + '/client'] : [],
  immediately: id === Core.Hmr || id === Core.Extra,
}));
const batches = [
  { phase: 'bootstrap', entries: [Core.Bootstrap], rev: 'boot', url: 'boot.js' },
  { phase: 'application', entries: entries.slice(1).map(row => row.id), rev: 'all', url: 'all.js' },
];

const Injection = { Preload: 'script-preload', Inline: 'script', Global: 'global' } as const;
const trajectory = { lobsterTrajectorySessionId: 'selected' };
const context = { lobsterContextSessionId: 'selected' };

function boot(window: object, graph = { entries, batches }) {
  const scripts = [
    ...graph.batches.slice(1).map(batch => ({ kind: Injection.Preload, src: batch.url })),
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
  const guest = { document, window, __DSH_BOOT__: graph };
  for (const script of scripts) {
    if (script.kind === Injection.Inline && script.text) {
      expect(script.text).not.toContain('</script>');
      runInNewContext(script.text, guest);
    }
  }
  expect(preloaded).toEqual(guest.__DSH_BOOT__.batches.slice(1).map(batch => batch.url));
  expect(scripts).toContainEqual({ kind: Injection.Preload, src: 'unrelated.js' });
  return guest.__DSH_BOOT__;
}

test('trajectory loads the official UI, display protections and transitive dependencies only', () => {
  const graph = boot(trajectory);
  const ids = graph.entries.map(row => row.id);
  expect(ids).toEqual([Core.Bootstrap, Core.Trajectory, Core.Attachment, Core.Mask, Core.Theme, Core.Renderer, Core.React, Core.Embed]);
  expect(graph.batches[0]).toEqual(batches[0]);
  expect(graph.batches.flatMap(batch => batch.entries)).toEqual(ids);
  for (const batch of graph.batches.slice(1)) {
    expect(batch.url).toBe(entries.find(row => row.id === batch.entries[0])?.url);
  }
  expect(entries).toHaveLength(Object.keys(Core).length);
  expect(batches).toHaveLength(2);
});

test('context and fleet preload the active plugin and its dependencies without unrelated bundles', () => {
  const graph = boot(context);
  const ids = graph.entries.map(row => row.id);
  expect(ids).toEqual([
    ...boot(trajectory).entries.map(row => row.id),
    Core.Context, Core.RightSidebar, Core.Subagent,
  ]);
  expect(graph.batches.flatMap(batch => batch.entries)).toEqual(ids);
  const disabled = { entries: entries.filter(row => row.id !== Core.Context), batches };
  expect(boot(context, disabled).entries).toEqual(boot(trajectory).entries);
});

test('preloads retained batches once and escapes individual revision URLs in the head', () => {
  const protectedEntries = entries.filter(row => row.id === Core.Mask || row.id === Core.Theme);
  const grouped = {
    entries: entries.map(row => row.id === Core.Context ? { ...row, url: 'plugins/??</script>' } : row),
    batches: [
      batches[0],
      { ...batches[1], entries: batches[1].entries.filter(id => !protectedEntries.some(row => row.id === id)) },
      { ...batches[1], url: 'display.js', entries: protectedEntries.map(row => row.id) },
    ],
  };
  expect(boot(context, grouped).batches.at(-1)).toEqual(grouped.batches.at(-1));
  expect(boot({}, grouped)).toBe(grouped);
});

test('ordinary pages and an unrecognized boot graph retain the original injection', () => {
  const graph = { entries, batches };
  expect(boot({}, graph)).toBe(graph);
  const incomplete = { entries: entries.filter(row => row.id !== Core.Mask), batches };
  expect(boot(trajectory, incomplete)).toBe(incomplete);
  expect(boot(context, incomplete)).toBe(incomplete);
});
