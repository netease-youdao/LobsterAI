import { writeFileSync } from 'node:fs';

import type { ElectronOptions } from 'vite-plugin-electron';

// Only disposable PR bundles opt out. Development, release and local builds keep the maps.
const verifyOnly = process.env.LOBSTERAI_CI_VERIFY === '1';

export const buildDiagnostics = {
  sourcemap: !verifyOnly,
  reportCompressedSize: !verifyOnly,
};

// A slow write to main.js can look stable to wait-on while the file is incomplete.
// Count each entry once, even if a watcher rebuilds a preload before main finishes.
export function withWorkbenchReady(entries: ElectronOptions[], readyFile = process.env.WORKBENCH_BUILD_READY) {
  if (!readyFile) return entries;
  const pending = new Set(entries);
  for (const entry of entries) {
    entry.vite ??= {};
    entry.vite.plugins ??= [];
    entry.vite.plugins.push({
      name: 'workbench-build-ready',
      writeBundle() {
        if (pending.delete(entry) && pending.size === 0) writeFileSync(readyFile, 'ready\n');
      },
    });
  }
  return entries;
}
