import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { build, type Metafile } from 'esbuild';
import { expect, test } from 'vitest';

// esbuild resolves aliases, directory indexes and re-exports and removes type-only edges.
// Lazy imports are allowed to load features after the importing module has initialized.
function checkImports(inputs: Metafile['inputs']): string[] {
  const violations: string[] = [];
  const visited = new Set<string>();
  const stack: string[] = [];
  const active = new Set<string>();
  function visit(file: string): void {
    if (active.has(file)) {
      violations.push([...stack.slice(stack.indexOf(file)), file].join(' -> '));
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    stack.push(file);
    active.add(file);
    for (const edge of inputs[file].imports) {
      if (edge.external || !inputs[edge.path]) continue;
      if (file.startsWith('src/main/') && edge.path.startsWith('src/renderer/')) {
        violations.push(file + ' -> ' + edge.path);
      }
      if (edge.kind === 'import-statement' || edge.kind === 'require-call') visit(edge.path);
    }
    active.delete(file);
    stack.pop();
  }
  for (const file of Object.keys(inputs)) visit(file);
  return violations;
}

test('production modules have no static runtime cycles or main-to-renderer imports', async () => {
  const entryPoints = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !/\.(?:d|test|spec)\.tsx?$/.test(file))
    .map(file => join('src', file));
  const { metafile } = await build({
    entryPoints,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    splitting: true,
    packages: 'external',
    external: ['*.css', '*.svg', '*.png', '*.webp', '*.jpg', '*.webm', '*.woff2', '*.json', '*.md', '*.gif', '*.html'],
    outdir: 'output/module-boundaries',
    write: false,
    logLevel: 'silent',
    metafile: true,
  });
  expect(metafile.inputs['src/main/main.ts']).toBeDefined();
  expect(checkImports(metafile.inputs)).toEqual([]);
}, 60_000);
