// Host-side anchor for the chromeless embedded DSH client.
export const name = 'lobster-embed-shell';

// Runs in the document between DSH's head injections and its boot-ready gate.
// Keep the official trajectory, attachment renderers, masking and display
// preferences. Resolve dependencies from the current graph, never from disk.
export function trajectoryGraph(graph) {
  if (!Array.isArray(graph?.entries) || !Array.isArray(graph.batches)) return graph;
  const rows = new Map(graph.entries.map(row => [row.id, row]));
  const keep = new Set([
    '@lobsterai/dsh-embed-shell',
    '@deepseek-ai/dsh-client-ui-trajectory',
    '@deepseek-ai/dsh-client-ui-attachment',
    '@deepseek-ai/dsh-client-ui-secret-mask',
    '@deepseek-ai/dsh-client-ui-theme',
  ]);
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

// A static preload link starts the *full* batch before the graph is read.
// Preserve its position ahead of the bootstrap script for regular pages.
function preloadBatch(src) {
  if (window.lobsterTrajectorySessionId) return;
  const link = document.createElement('link');
  link.rel = 'preload';
  link.as = 'script';
  link.href = src;
  document.head.append(link);
}

export function apply(ctx) {
  ctx.inject(['clientModules'], modules => {
    modules.on('webserver/index-inject', table => {
      const graph = table.find(row => row.kind === 'global' && row.name === '__DSH_BOOT__')?.value;
      const batches = new Set(graph?.batches?.map(batch => batch.url));
      for (const [index, row] of table.entries()) {
        if (row.kind !== 'script-preload' || !batches.has(row.src)) continue;
        const url = JSON.stringify(row.src).replaceAll('<', '\\u003c');
        table[index] = { kind: 'script', placement: 'head', text: `(${preloadBatch})(${url});` };
      }
      table.push({
        kind: 'script', placement: 'body',
        text: `if (window.lobsterTrajectorySessionId) globalThis.__DSH_BOOT__ = (${trajectoryGraph})(globalThis.__DSH_BOOT__);`,
      });
    });
  });
}
