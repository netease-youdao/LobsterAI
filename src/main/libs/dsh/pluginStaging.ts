import { promises as fs } from 'node:fs';
import path from 'node:path';

import { DSH_CHANNELS_BUNDLE_NAME, DSH_HOST_BUNDLE_NAME, DshPluginApplicationStatus, DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import type { DshHostManager } from './dshHostManager';
import type { DshPluginUpdateBundleOptions, DshPluginUpdateResult } from './dshTypertClient';
import { pluginHealth } from './pluginHealth';

const MANIFEST = 'package.json';

// Use the pinned package manager with no active user bundles, user patches,
// approved builds, account, providers, IM configuration or workspace replay.
export async function stagePluginUpdate(
  manager: DshHostManager, name: string, version: string, options: DshPluginUpdateBundleOptions,
): Promise<DshPluginUpdateResult> {
  const live = manager.getClient();
  const current = (await live.listPluginBundles()).find(bundle => bundle.name === name);
  if (!current?.version || !current.installed || !current.enabled
    || pluginHealth(current, await live.listPluginInventory()).health !== DshPluginHealth.Running) {
    throw new Error('Cannot verify the current plugin version');
  }
  const from = current.version;
  await manager.pluginRecovery.stage({ name, from, to: version }, async (candidate, scratch) => {
    const host = manager.createStagingHost(scratch);
    host.on('error', () => { /* startup failures propagate through start() */ });
    host.on('pluginUpdateState', progress => manager.emit('pluginUpdateState', progress));
    const profile = host.getStatus().profileDir;
    await fs.mkdir(path.dirname(profile), { recursive: true, mode: 0o700 });
    await fs.rename(candidate, profile);
    const file = path.join(profile, MANIFEST);
    const original = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!original.dependencies?.[name] || !original.dsh?.profile?.bundles?.includes(name)) {
      throw new Error('Plugin selection changed');
    }
    for (const [dependency, spec] of Object.entries(original.dependencies)) {
      if (dependency === DSH_HOST_BUNDLE_NAME || dependency === DSH_CHANNELS_BUNDLE_NAME) continue;
      if (typeof spec !== 'string' || /^(?:file:|link:|workspace:|portal:|[./\\]|[a-z]:[\\/])/i.test(spec.trim())) {
        throw new Error('Local dependency cannot be safely relocated');
      }
    }
    const manifest = { name: 'lobsterai-dsh-profile', private: true, type: 'module', dependencies: original.dependencies };
    await fs.writeFile(file, JSON.stringify(manifest));
    await fs.writeFile(path.join(profile, 'pnpm-workspace.yaml'),
      'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\n');
    try {
      await host.start();
      const client = host.getClient();
      const installed = (await client.listPluginBundles()).find(bundle => bundle.name === name);
      if (installed?.enabled !== false || installed.version !== from) throw new Error('Unexpected staging profile');
      const result = await client.updatePluginBundle(name, version, options);
      if (result.result.application !== DshPluginApplicationStatus.Applied
        && result.result.application !== DshPluginApplicationStatus.RestartRequired) throw new Error('Staged update failed');
      const target = (await client.listPluginBundles()).find(bundle => bundle.name === name);
      if (target?.error || !target?.installed || target.enabled || target.version !== version
        || !target.rows.length || result.result.pendingBuilds?.length) throw new Error('Plugin candidate unavailable');
    } finally {
      await host.stop();
    }
    // Preserve all live selection and configuration fields, changing only the
    // dependency published by the staged update and its resolved dependency tree.
    const updated = JSON.parse(await fs.readFile(file, 'utf8'));
    if (typeof updated.dependencies?.[name] !== 'string') throw new Error('Missing installed dependency');
    original.dependencies[name] = updated.dependencies[name];
    for (const [other, spec] of Object.entries(original.dependencies)) {
      if (updated.dependencies[other] !== spec) throw new Error('Unrelated dependency changed');
    }
    await fs.writeFile(file, JSON.stringify(original, null, 2) + '\n');
    await fs.rename(profile, candidate);
    if (manager.getClient() !== live) throw new Error('Live Host changed during staging');
  });
  return {
    from, to: version, step: 'install',
    result: {
      changed: true, stage: 'install', target: name, application: DshPluginApplicationStatus.RestartRequired,
    },
  };
}
