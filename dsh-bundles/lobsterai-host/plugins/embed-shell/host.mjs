// Host-side anchor for the chromeless embedded DSH client.
export const name = 'lobster-embed-shell';

// Resolve the view's dependencies from the live Host graph. Never activate
// a disabled plugin or turn a stale Context tab into a full-page boot.
export function sessionViewGraph(graph, context) {
  if (!Array.isArray(graph?.entries) || !Array.isArray(graph.batches)) return graph;
  const rows = new Map(graph.entries.map(row => [row.id, row]));
  const keep = new Set([
    '@lobsterai/dsh-embed-shell',
    '@deepseek-ai/dsh-client-ui-trajectory',
    '@deepseek-ai/dsh-client-ui-attachment',
    '@deepseek-ai/dsh-client-ui-secret-mask',
    '@deepseek-ai/dsh-client-ui-theme',
  ]);
  if (context && rows.has('dsh-context')) {
    keep.add('dsh-context');
    // Fleet can open a child conversation through the native subagent pane.
    const subagent = '@deepseek-ai/dsh-client-ui-subagent';
    if (rows.has(subagent)) keep.add(subagent);
  }
  for (const batch of graph.batches) {
    if (batch.phase === 'bootstrap') for (const id of batch.entries) keep.add(id);
  }
  const hmr = '@deepseek-ai/dsh-client-hmr';
  for (const row of graph.entries) {
    if (row.immediately && row.id.startsWith('@deepseek-ai/') && row.id !== hmr) keep.add(row.id);
  }
  // Set iteration also visits newly added dependencies. React and other
  // static imports have no graph row. HMR would restore the full graph.
  for (const id of keep) {
    const row = rows.get(id);
    if (!row || id === hmr) return graph;
    for (const dep of row.inject ?? []) keep.add(dep);
    for (const specifier of row.external ?? []) {
      const dep = rows.has(specifier) ? specifier : specifier.replace(/\/client$/, '');
      if (rows.has(dep)) keep.add(dep);
    }
  }
  // DSH serves only advertised combos or the revisioned individual entries.
  const batches = graph.batches.flatMap(batch => {
    const ids = batch.entries.filter(id => keep.has(id));
    if (ids.length === batch.entries.length) return [batch];
    return ids.map(id => {
      const { url, rev } = rows.get(id);
      return { phase: batch.phase, url, rev, entries: [id] };
    });
  });
  return { ...graph, entries: graph.entries.filter(row => keep.has(row.id)), batches };
}

function preloadScript(src) {
  const link = document.createElement('link');
  link.rel = 'preload';
  link.as = 'script';
  link.href = src;
  document.head.append(link);
}

// Both the browser and the Host use the same graph filter. Start fetching
// the selected scripts in the head, before the blocking bootstrap script.
// DSH only serves revision URLs it advertised for the current generation.
function preloadViews(trajectory, context, preload) {
  const urls = window.lobsterTrajectorySessionId ? trajectory : window.lobsterContextSessionId ? context : [];
  for (const url of urls) preload(url);
}

function scriptUrls(graph, context) {
  const urls = sessionViewGraph(graph, context).batches
    .filter(batch => batch.phase === 'application')
    .map(batch => batch.url);
  return JSON.stringify(urls).replaceAll('<', '\\u003c');
}

export function apply(ctx) {
  ctx.inject(['clientModules'], modules => {
    modules.on('webserver/index-inject', table => {
      const graph = table.find(row => row.kind === 'global' && row.name === '__DSH_BOOT__')?.value;
      if (!Array.isArray(graph?.batches)) return;
      const batches = new Set(graph.batches.map(batch => batch.url));
      let first = true;
      for (const [index, row] of table.entries()) {
        if (row.kind !== 'script-preload' || !batches.has(row.src)) continue;
        const url = JSON.stringify(row.src).replaceAll('<', '\\u003c');
        const views = first
          ? `else (${preloadViews})(${scriptUrls(graph, false)},${scriptUrls(graph, true)},${preloadScript});`
          : '';
        first = false;
        table[index] = {
          kind: 'script', placement: 'head',
          text: `if (!window.lobsterTrajectorySessionId && !window.lobsterContextSessionId) (${preloadScript})(${url});${views}`,
        };
      }
      table.push({
        kind: 'script', placement: 'body',
        text: `if (window.lobsterTrajectorySessionId || window.lobsterContextSessionId) globalThis.__DSH_BOOT__ = (${sessionViewGraph})(globalThis.__DSH_BOOT__, !!window.lobsterContextSessionId);`,
      });
    });
  });
}
